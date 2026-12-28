import { readFile } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

const codexBotId = 199175422;
const codexBotLogin = 'chatgpt-codex-connector[bot]';
const reviewTimeLimit = 12 * 60_000;

export function reviewAllowsMerge(comments, head, threads = []) {
  const summary = comments.findLast(({ user, body }) =>
    user?.id === codexBotId && user?.login === codexBotLogin
    && body?.includes('<!-- codex-pull-request-review-summary -->'));
  const status = summary?.body.match(/^<!-- codex-review-state:v1 (\{.*\}) -->$/m);
  if (!status) return false;

  const review = JSON.parse(status[1]).code_review;
  if (review?.commit_sha !== head || review.status !== 'completed') return false;
  const findings = threads.filter(({ comments: { nodes: [comment] } }) =>
    comment?.author?.login === 'chatgpt-codex-connector' && comment.originalCommit?.oid === head);
  if (findings.some(({ isResolved }) => !isResolved)) return false;

  return review.has_unresolved_findings === false
    || (review.has_any_findings === true && findings.length > 0);
}

// workflow_run grants the trusted main workflow write access without running PR code.
// A review comment is only a refresh hint: approval always comes from a fresh API read.
function commentHead(event) {
  const comment=event.comment;
  if (!['created','edited'].includes(event.action) || !event.issue?.pull_request
    || !Number.isSafeInteger(event.issue.number) || event.issue.number < 1
    || comment?.user?.id!==codexBotId || comment.user.login!==codexBotLogin
    || !comment.body?.includes('<!-- codex-pull-request-review-summary -->')) throw new Error('Untrusted review refresh event');
  const status=comment.body.match(/^<!-- codex-review-state:v1 (\{.*\}) -->$/m);
  const codeReview=status && JSON.parse(status[1]).code_review;
  if (!/^[a-f0-9]{40}$/.test(codeReview?.commit_sha)) throw new Error('Invalid review refresh SHA');
  return {number:event.issue.number,sha:codeReview.commit_sha};
}
function validatePr(pr, target, repo) {
  if (pr?.state!=='open'||pr.number!==target.number||pr.head?.sha!==target.sha||pr.base?.ref!=='main'
    ||pr.head?.repo?.id!==repo.id||pr.base?.repo?.id!==repo.id) throw new Error('PR is no longer exact current same-repository head');
}
export function reviewEvent(event, {pr,ci} = {}) {
  const run = event.workflow_run;
  const repo = event.repository;
  if (!Number.isSafeInteger(repo?.id) || repo.id < 1) throw new Error('Invalid repository event');
  if (!run) {
    const target=commentHead(event);
    validatePr(pr,target,repo);
    if (!ci) throw new Error('No current successful CI for review refresh');
    const validated=reviewEvent({repository:repo,workflow_run:ci});
    if (validated.number!==target.number||validated.sha!==target.sha) throw new Error('Review refresh CI mismatch');
    return target;
  }
  const [candidate] = run.pull_requests ?? [];
  if (run.name !== 'CI' || run.event !== 'pull_request' || run.conclusion !== 'success'
    || run.head_repository?.id !== repo.id || run.pull_requests?.length !== 1
    || candidate.base?.ref !== 'main' || candidate.base?.repo?.id !== repo.id
    || candidate.head?.repo?.id !== repo.id || candidate.head?.sha !== run.head_sha
    || !Number.isSafeInteger(candidate.number) || candidate.number < 1 || !/^[a-f0-9]{40}$/.test(run.head_sha)) {
    throw new Error('Not an exact same-repository successful PR CI run');
  }
  return { number: candidate.number, sha: run.head_sha };
}

async function github(url, payload) {
  const response = await fetch(url, {
    headers: {
      Authorization: `Bearer ${process.env.GH_TOKEN}`,
      Accept: 'application/vnd.github+json',
    },
    ...(payload && { method: 'POST', body: JSON.stringify(payload) }),
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) throw new Error(`GitHub API returned HTTP ${response.status}`);
  return response.json();
}

// Read GitHub itself, not only the triggering payload. A late/repeated review update
// may refer to a superseded head or to an earlier CI run.
export async function liveReviewTarget(event) {
  const root=`${process.env.GITHUB_API_URL}/repos/${process.env.GITHUB_REPOSITORY}`;
  const hint=event.workflow_run?reviewEvent(event):commentHead(event);
  const pr=await github(`${root}/pulls/${hint.number}`);
  // Refresh hints may arrive out of order. Never let a stale hint cancel the
  // current check without re-evaluating the current head; it conveys no approval.
  const target={number:hint.number,sha:pr.head?.sha};
  if (!/^[a-f0-9]{40}$/.test(target.sha)) throw new Error('Invalid current SHA');
  validatePr(pr,target,event.repository);
  const workflow=await github(`${root}/actions/workflows/ci.yml`);
  const all=await github(`${root}/actions/workflows/ci.yml/runs?event=pull_request&head_sha=${target.sha}&per_page=100`);
  const ci=all.workflow_runs.sort((a,b)=>b.id-a.id)[0];
  if (!ci || ci.workflow_id!==workflow.id || ci.status!=='completed') throw new Error('Current CI missing or incomplete');
  const validated=reviewEvent({repository:event.repository,workflow_run:ci});
  if (validated.number!==target.number||validated.sha!==target.sha) throw new Error('Current CI target mismatch');
  const jobs=await github(`${root}/actions/runs/${ci.id}/jobs?per_page=100`);
  const names=['Tests (Node 22)','Tests (Node 24)','Docker smoke test','Browser language and audio','Required checks'];
  if (!names.every(name=>jobs.jobs.filter(job=>job.name===name).length===1 && jobs.jobs.some(j=>j.name===name&&j.status==='completed'&&j.conclusion==='success'))) throw new Error('Full CI jobs not successful');
  return target;
}

export async function reviewThreads(owner, repo, number) {
  const query = `query($owner: String!, $repo: String!, $number: Int!, $cursor: String) {
    repository(owner: $owner, name: $repo) {
      pullRequest(number: $number) {
        headRefOid
        reviewThreads(first: 100, after: $cursor) {
          pageInfo { hasNextPage endCursor }
          nodes {
            isResolved
            comments(first: 1) { nodes { author { login } originalCommit { oid } } }
          }
        }
      }
    }
  }`;
  const threads = [];
  let cursor = null;
  let head;
  do {
    const result = await github(process.env.GITHUB_GRAPHQL_URL, {
      query, variables: { owner, repo, number, cursor },
    });
    if (result.errors) throw new Error('GitHub GraphQL failed to read review threads');
    const pr = result.data.repository.pullRequest;
    head = pr.headRefOid;
    const { nodes, pageInfo } = pr.reviewThreads;
    threads.push(...nodes);
    cursor = pageInfo.hasNextPage ? pageInfo.endCursor : null;
  } while (cursor);
  return { head, threads };
}

async function main() {
  const event = JSON.parse(await readFile(process.env.GITHUB_EVENT_PATH, 'utf8'));
  const { number, sha } = await liveReviewTarget(event);
  const repository = process.env.GITHUB_REPOSITORY;
  const [owner, repo] = repository.split('/');
  const issueUrl = `${process.env.GITHUB_API_URL}/repos/${repository}/issues/${number}/comments`;
  const deadline = Date.now() + reviewTimeLimit;
  console.log(`Waiting for Codex review of PR #${number}, commit ${sha}.`);

  while (Date.now() < deadline) {
    const comments = [];
    for (let page = 1; ; page += 1) {
      const batch = await github(`${issueUrl}?per_page=100&page=${page}`);
      comments.push(...batch);
      if (batch.length < 100) break;
    }
    const { head, threads } = await reviewThreads(owner, repo, number);
    if (head !== sha) throw new Error('PR head changed. Use the check for the new commit.');
    if (reviewAllowsMerge(comments, sha, threads)) {
      console.log('Codex reviewed this commit and its findings are resolved.');
      return;
    }
    await sleep(15_000);
  }
  throw new Error('Codex review is missing, incomplete, or has unresolved findings. After review and resolution, rerun this check if it has timed out.');
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv[2] === '--event') {
    const event = JSON.parse(await readFile(process.env.GITHUB_EVENT_PATH, 'utf8'));
    const { number, sha } = await liveReviewTarget(event);
    console.log(`number=${number}\nsha=${sha}`);
  } else {
    await main();
  }
}
