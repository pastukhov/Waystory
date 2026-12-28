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

test('validates exact successful CI run identity for human and Dependabot PRs', async () => {
  const { reviewEvent } = await import('../scripts/ci-codex-review.mjs');
  const sha = 'a'.repeat(40);
  const repo = { id: 123, full_name: 'owner/repo' };
  const pull = { number: 42, head: { sha, repo: { id: 123 } }, base: { ref: 'main', repo: { id: 123 } } };
  const run = { workflow_run: { name: 'CI', event: 'pull_request', conclusion: 'success', actor: { login: 'dependabot[bot]' }, head_sha: sha, head_repository: repo, pull_requests: [pull] }, repository: repo };
  const copy = () => structuredClone(run);
  assert.deepEqual(reviewEvent(run), { number: 42, sha });
  for (const change of [r => r.workflow_run.head_sha = 'b'.repeat(40), r => r.workflow_run.event = 'push', r => r.workflow_run.conclusion = 'failure', r => r.workflow_run.head_repository.id = 456, r => r.workflow_run.pull_requests[0].head.repo.id = 456, r => r.workflow_run.pull_requests[0].base.ref = 'other', r => r.workflow_run.pull_requests[0].base.repo.id = 456, r => r.workflow_run.pull_requests = [], r => r.workflow_run.pull_requests.push(pull), r => r.workflow_run.name = 'Other', r => r.repository.id = undefined]) {
    const event = copy(); change(event); assert.throws(() => reviewEvent(event));
  }
  const human = copy(); human.workflow_run.actor.login = 'pastukhov';
  assert.deepEqual(reviewEvent(human), { number: 42, sha });
  assert.throws(() => reviewEvent({ number: 42, pull_request: { head: { sha } } }));
});


test('authenticated review revisions refresh only exact current same-repo PR with successful CI', async () => {
  const { reviewEvent } = await import('../scripts/ci-codex-review.mjs');
  const sha='a'.repeat(40), repo={id:123,full_name:'owner/repo'};
  const pr={number:42,state:'open',head:{sha,repo},base:{ref:'main',repo}};
  const ci={name:'CI',event:'pull_request',conclusion:'success',head_sha:sha,head_repository:repo,pull_requests:[pr]};
  const event={action:'edited',repository:repo,issue:{number:42,pull_request:{}},comment:summary({...review,commit_sha:sha,status:'running'})};
  assert.deepEqual(reviewEvent(event,{pr,ci}),{number:42,sha});
  const done=structuredClone(event);done.action='created';done.comment=summary({...review,commit_sha:sha});
  assert.deepEqual(reviewEvent(done,{pr,ci}),{number:42,sha});
  assert.throws(()=>reviewEvent({...event,comment:summary({...review,commit_sha:sha},{...bot,id:7})},{pr,ci}));
  assert.throws(()=>reviewEvent({...event,comment:summary({...review,commit_sha:'b'.repeat(40)})},{pr,ci}));
  assert.throws(()=>reviewEvent({...event,action:'deleted'},{pr,ci}));
  assert.throws(()=>reviewEvent({...event,issue:{number:42}},{pr,ci}));
  assert.throws(()=>reviewEvent(event,{pr:{...pr,head:{sha,repo:{id:99}}},ci}));
  assert.throws(()=>reviewEvent(event,{pr:{...pr,state:'closed'},ci}));
  assert.throws(()=>reviewEvent(event,{pr,ci:{...ci,conclusion:'failure'}}));
  assert.throws(()=>reviewEvent(event,{pr,ci:{...ci,head_sha:'b'.repeat(40)}}));
  // Another review of the same head invalidates an earlier successful summary.
  assert.equal(reviewAllowsMerge([done.comment,event.comment],sha),false);
});

test('live refresh uses newest exact full CI run and current PR, never stale event or forged evidence', async () => {
  const {createServer}=await import('node:http');
  const {once}=await import('node:events');
  const {liveReviewTarget}=await import('../scripts/ci-codex-review.mjs');
  const sha='a'.repeat(40), stale='b'.repeat(40), repo={id:123,full_name:'owner/repo'};
  const pr={number:42,state:'open',head:{sha,repo},base:{ref:'main',repo}};
  const run={id:7,workflow_id:5,name:'CI',event:'pull_request',status:'completed',conclusion:'success',head_sha:sha,head_repository:repo,pull_requests:[pr]};
  const jobs=['Tests (Node 22)','Tests (Node 24)','Docker smoke test','Browser language and audio','Required checks'].map(name=>({name,status:'completed',conclusion:'success'}));
  let scenario='green';
  const root='/repos/owner/repo';
  const server=createServer((req,res)=>{
    const path=new URL(req.url,'http://localhost').pathname;
    const body=path===root+'/pulls/42'?pr:path===root+'/actions/workflows/ci.yml'?{id:5}:path===root+'/actions/workflows/ci.yml/runs'?{workflow_runs:scenario==='new-red'?[run,{...run,id:8,conclusion:'failure'}]:scenario==='forged-workflow'?[{...run,workflow_id:6}]:[run]}:path===root+'/actions/runs/7/jobs'?{jobs:scenario==='missing-job'?jobs.slice(1):jobs}:null;
    if(!body){res.writeHead(404);res.end();return;}
    res.setHeader('content-type','application/json');res.end(JSON.stringify(body));
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const saved={GITHUB_API_URL:process.env.GITHUB_API_URL,GITHUB_REPOSITORY:process.env.GITHUB_REPOSITORY,GH_TOKEN:process.env.GH_TOKEN};
  Object.assign(process.env,{GITHUB_API_URL:`http://127.0.0.1:${server.address().port}`,GITHUB_REPOSITORY:'owner/repo',GH_TOKEN:'fixture-token'});
  try {
    const event={repository:repo,workflow_run:run};
    assert.deepEqual(await liveReviewTarget(event),{number:42,sha});
    // An authentic but delayed comment is a hint only; current exact CI decides.
    const refresh={action:'edited',repository:repo,issue:{number:42,pull_request:{}},comment:summary({...review,commit_sha:stale})};
    assert.deepEqual(await liveReviewTarget(refresh),{number:42,sha});
    const oldRun={...run,head_sha:stale,pull_requests:[{...pr,head:{sha:stale,repo}}]};
    assert.deepEqual(await liveReviewTarget({repository:repo,workflow_run:oldRun}),{number:42,sha});
    // The old comment itself can never approve the current head.
    assert.equal(reviewAllowsMerge([refresh.comment],sha),false);
    for (scenario of ['new-red','forged-workflow','missing-job']) await assert.rejects(liveReviewTarget(event));
    scenario='green';
    await assert.rejects(liveReviewTarget({...event,workflow_run:{...run,head_sha:stale}}));
    await assert.rejects(liveReviewTarget({...refresh,comment:{...refresh.comment,user:{...bot,id:4}}}));
  } finally {
    for(const [key,value] of Object.entries(saved)){if(value===undefined)delete process.env[key];else process.env[key]=value;}
    server.close();await once(server,'close');
  }
});
