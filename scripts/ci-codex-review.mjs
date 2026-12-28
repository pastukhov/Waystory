import { readFile } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { shaOk, baseUpToDate, exactCi } from './ci-evidence.mjs';

const codexBotId = 199175422;
const codexBotLogin = 'chatgpt-codex-connector[bot]';
const reviewTimeLimit = 12 * 60_000;

export function reviewAllowsMerge(comments, head, threads = []) {
  const summaries = comments.filter(({ user, body }) =>
    user?.id === codexBotId && user?.login === codexBotLogin
    && body?.includes('<!-- codex-pull-request-review-summary -->'));
  // GitHub lists comments in creation order, but an older summary can be edited
  // after a newer one. A rereview must invalidate earlier approval regardless.
  const timed=summaries.filter(c=>Number.isFinite(Date.parse(c.updated_at)));
  if(timed.length>0 && timed.length!==summaries.length) return false;
  const ordered=timed.sort((a,b)=>Date.parse(b.updated_at)-Date.parse(a.updated_at)||Number(b.id)-Number(a.id));
  if(ordered.length>1&&ordered[0].updated_at===ordered[1].updated_at&&ordered[0].body!==ordered[1].body) return false;
  const summary=ordered[0]??summaries.at(-1);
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
    || candidate.base?.ref !== 'main' || candidate.base?.repo?.id !== repo.id || !shaOk(candidate.base?.sha)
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
      ...(payload ? {'Content-Type':'application/json'} : {}),
    },
    ...(payload && { method: 'POST', body: JSON.stringify(payload) }),
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) throw new Error(`GitHub API returned HTTP ${response.status}`);
  return response.json();
}

async function currentMain(root) {
  const sha=(await github(`${root}/git/ref/heads/main`)).object.sha;
  if(!shaOk(sha)) throw new Error('Invalid live main SHA');
  return sha;
}
async function currentEvidence(root,pr,repo,main,workflowId) {
  if(!baseUpToDate(pr,main,await github(`${root}/compare/${main}...${pr.head.sha}`))) return false;
  const all=await github(`${root}/actions/workflows/ci.yml/runs?event=pull_request&head_sha=${pr.head.sha}&per_page=100`);
  const ci=all.workflow_runs.sort((a,b)=>b.id-a.id)[0];
  if (!ci || ci.workflow_id!==workflowId || ci.status!=='completed' || ci.conclusion!=='success') return false;
  const result=await github(`${root}/actions/runs/${ci.id}/jobs?per_page=100`);
  return exactCi(ci,result.jobs,pr,repo,workflowId);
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
  if (!shaOk(target.sha)) throw new Error('Invalid current SHA');
  validatePr(pr,target,event.repository);
  const base=await currentMain(root);
  if(process.env.GITHUB_SHA!==base) throw new Error('Review workflow is not running trusted current main');
  const workflow=await github(`${root}/actions/workflows/ci.yml`);
  if(!await currentEvidence(root,pr,event.repository,base,workflow.id) || await currentMain(root)!==base) throw new Error('Exact current main/full CI evidence missing or stale');
  return {...target,base};
}

// Native stale-status invalidation after main moves. The PR API's base.sha may
// still describe the prior base; compare actual main to the exact open head.
// This path never publishes success, never reads PR artifacts, and rechecks just
// before writing so a stale notification cannot invalidate a fresher head.
export async function invalidateStaleReviews(event,expectedMain,targetUrl) {
  const repo=event.repository;
  if (repo?.full_name!==process.env.GITHUB_REPOSITORY || !Number.isSafeInteger(repo.id) || !shaOk(expectedMain)) throw new Error('Invalid main invalidation context');
  const run=event.workflow_run;
  if (run ? run.name!=='CI'||!['push','workflow_dispatch'].includes(run.event)||run.head_repository?.id!==repo.id||run.head_branch!=='main' : event.ref!=='refs/heads/main') throw new Error('Not a trusted main transition');
  const root=`${process.env.GITHUB_API_URL}/repos/${process.env.GITHUB_REPOSITORY}`;
  const base=await currentMain(root);
  if(base!==expectedMain || (run?run.head_sha:event.after)!==base) return;
  const workflow=await github(`${root}/actions/workflows/ci.yml`);
  const isCandidate=pr=>pr.state==='open'&&pr.base?.ref==='main'&&pr.head?.repo?.id===repo.id&&pr.base?.repo?.id===repo.id&&shaOk(pr.head.sha);
  for(let page=1; ;page++) {
    const candidates=await github(`${root}/pulls?state=open&base=main&per_page=100&page=${page}`);
    for(const candidate of candidates) {
      if(!isCandidate(candidate)) continue;
      if(await currentMain(root)!==base) return;
      const pr=await github(`${root}/pulls/${candidate.number}`);
      if(!isCandidate(pr)||pr.head.sha!==candidate.head.sha||await currentEvidence(root,pr,repo,base,workflow.id)) continue;
      const fresh=await github(`${root}/pulls/${pr.number}`);
      if(!isCandidate(fresh)||fresh.head.sha!==pr.head.sha||await currentMain(root)!==base||await currentEvidence(root,fresh,repo,base,workflow.id)) continue;
      // A newer head cannot be invalidated using an older PR snapshot.
      const last=await github(`${root}/pulls/${pr.number}`);
      if(!isCandidate(last)||last.head.sha!==fresh.head.sha||await currentMain(root)!==base||await currentEvidence(root,last,repo,base,workflow.id)) continue;
      await github(`${root}/statuses/${last.head.sha}`,{state:'failure',context:'Codex review complete',description:'Main advanced; exact-base CI required',target_url:targetUrl});
      console.log(`Invalidated stale Codex status for #${pr.number} ${last.head.sha}`);
    }
    if(candidates.length<100) break;
  }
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
  const { number, sha, base } = await liveReviewTarget(event);
  const repository = process.env.GITHUB_REPOSITORY;
  const [owner, repo] = repository.split('/');
  const issueUrl = `${process.env.GITHUB_API_URL}/repos/${repository}/issues/${number}/comments`;
  const deadline = Date.now() + reviewTimeLimit;
  console.log(`Waiting for Codex review of PR #${number}, commit ${sha}.`);

  async function currentReviewAllowsMerge() {
    const comments=[];
    for (let page=1; ;page++) {
      const batch=await github(`${issueUrl}?per_page=100&page=${page}`);
      comments.push(...batch);
      if(batch.length<100) break;
    }
    const {head,threads}=await reviewThreads(owner,repo,number);
    if(head!==sha) throw new Error('PR head changed. Use the check for the new commit.');
    return reviewAllowsMerge(comments,sha,threads);
  }
  while (Date.now() < deadline) {
    if(await currentMain(`${process.env.GITHUB_API_URL}/repos/${repository}`)!==base) throw new Error('Main advanced; exact-base CI required');
    if (await currentReviewAllowsMerge()) {
      const fresh=await liveReviewTarget(event);
      if(fresh.sha!==sha||fresh.base!==base) throw new Error('PR/main changed before publishing approval');
      if(await currentReviewAllowsMerge()) {
        console.log('Codex reviewed this commit and its findings are resolved.');
        return;
      }
    }
    await sleep(15_000);
  }
  throw new Error('Codex review is missing, incomplete, or has unresolved findings. After review and resolution, rerun this check if it has timed out.');
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv[2] === '--invalidate') {
    const event=JSON.parse(await readFile(process.env.GITHUB_EVENT_PATH,'utf8'));
    await invalidateStaleReviews(event,process.env.GITHUB_SHA,`${process.env.GITHUB_SERVER_URL}/${process.env.GITHUB_REPOSITORY}/actions/runs/${process.env.GITHUB_RUN_ID}`);
  } else if (process.argv[2] === '--event') {
    const event = JSON.parse(await readFile(process.env.GITHUB_EVENT_PATH, 'utf8'));
    const { number, sha } = await liveReviewTarget(event);
    console.log(`number=${number}\nsha=${sha}`);
  } else {
    await main();
  }
}
