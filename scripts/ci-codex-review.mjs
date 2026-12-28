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

// workflow_run grants the trusted workflow write access even for Dependabot PRs.
// Accept only an exact, successful CI run from this repository's Dependabot PR.
export function reviewEvent(event) {
  const run = event.workflow_run;
  if (!run) {
    const number = event.number;
    const sha = event.pull_request?.head?.sha;
    if (!Number.isSafeInteger(number) || number < 1 || !/^[a-f0-9]{40}$/.test(sha)) throw new Error('Invalid PR event');
    return { number, sha };
  }
  const repo = event.repository;
  const [pr] = run.pull_requests ?? [];
  if (!Number.isSafeInteger(repo?.id) || repo.id < 1 || run.name !== 'CI' || run.event !== 'pull_request' || run.conclusion !== 'success'
    || run.actor?.login !== 'dependabot[bot]' || run.head_repository?.id !== repo.id
    || run.pull_requests?.length !== 1 || pr.base?.ref !== 'main' || pr.base?.repo?.id !== repo.id
    || pr.head?.repo?.id !== repo.id || pr.head?.sha !== run.head_sha
    || !Number.isSafeInteger(pr.number) || pr.number < 1 || !/^[a-f0-9]{40}$/.test(run.head_sha)) {
    throw new Error('Not an exact same-repository Dependabot CI run');
  }
  return { number: pr.number, sha: run.head_sha };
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
  const { number, sha } = reviewEvent(event);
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
    const { number, sha } = reviewEvent(event);
    console.log(`number=${number}\nsha=${sha}`);
  } else {
    await main();
  }
}
