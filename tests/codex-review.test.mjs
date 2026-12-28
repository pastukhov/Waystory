import assert from 'node:assert/strict';
import { test } from 'node:test';
import { reviewAllowsMerge } from '../scripts/ci-codex-review.mjs';

const head = 'current-head';
const review = { commit_sha: head, status: 'completed', has_any_findings: false, has_unresolved_findings: false };
const bot = { id: 199175422, login: 'chatgpt-codex-connector[bot]' };
const summary = (state, user = bot) => ({
  user,
  body: '<!-- codex-pull-request-review-summary -->\n'
    + '<!-- codex-review-state:v1 ' + JSON.stringify({ code_review: state }) + ' -->',
});
const finding = (isResolved, sha = head) => ({
  isResolved,
  comments: { nodes: [{ author: { login: 'chatgpt-codex-connector' }, originalCommit: { oid: sha } }] },
});

test('requires an authentic, complete review of the exact head', () => {
  assert.equal(reviewAllowsMerge([], head), false);
  assert.equal(reviewAllowsMerge([summary(review, { ...bot, id: 1 })], head), false);
  assert.equal(reviewAllowsMerge([summary({ ...review, commit_sha: 'old' })], head), false);
  assert.equal(reviewAllowsMerge([summary(review), summary({ ...review, status: 'running' })], head), false);
  assert.equal(reviewAllowsMerge([summary(review)], head), true);
});

test('requires findings to be resolved even when the summary is stale', () => {
  const comments = [summary({ ...review, has_any_findings: true, has_unresolved_findings: true })];
  assert.equal(reviewAllowsMerge(comments, head, []), false);
  assert.equal(reviewAllowsMerge(comments, head, [finding(true, 'old')]), false);
  assert.equal(reviewAllowsMerge(comments, head, [finding(true), finding(false)]), false);
  assert.equal(reviewAllowsMerge(comments, head, [finding(true), finding(true)]), true);
  assert.equal(reviewAllowsMerge([summary(review)], head, [finding(false)]), false);
});

test('validates exact Dependabot CI run identity before publishing review status', async () => {
  const { reviewEvent } = await import('../scripts/ci-codex-review.mjs');
  const sha = 'a'.repeat(40);
  const repo = { id: 123, full_name: 'owner/repo' };
  const pull = { number: 42, head: { sha, repo: { id: 123 } }, base: { ref: 'main', repo: { id: 123 } } };
  const run = { workflow_run: { name: 'CI', event: 'pull_request', conclusion: 'success', actor: { login: 'dependabot[bot]' }, head_sha: sha, head_repository: repo, pull_requests: [pull] }, repository: repo };
  const copy = () => structuredClone(run);
  assert.deepEqual(reviewEvent(run), { number: 42, sha });
  for (const change of [r => r.workflow_run.head_sha = 'b'.repeat(40), r => r.workflow_run.event = 'push', r => r.workflow_run.conclusion = 'failure', r => r.workflow_run.actor.login = 'fake-bot', r => r.workflow_run.head_repository.id = 456, r => r.workflow_run.pull_requests[0].head.repo.id = 456, r => r.workflow_run.pull_requests[0].base.ref = 'other', r => r.workflow_run.pull_requests[0].base.repo.id = 456, r => r.workflow_run.pull_requests = [], r => r.workflow_run.pull_requests.push(pull), r => r.workflow_run.name = 'Other', r => r.repository.id = undefined]) {
    const event = copy(); change(event); assert.throws(() => reviewEvent(event));
  }
  assert.deepEqual(reviewEvent({ number: 42, pull_request: { head: { sha } } }), { number: 42, sha });
});
