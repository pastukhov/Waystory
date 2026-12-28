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
  const olderCreatedButNewerEdited={...summary({...review,status:'running'}),id:10,updated_at:'2026-12-28T10:01:00Z'};
  const newerCreatedOldEdit={...summary(review),id:11,updated_at:'2026-12-28T10:00:00Z'};
  assert.equal(reviewAllowsMerge([olderCreatedButNewerEdited,newerCreatedOldEdit],head),false);
  assert.equal(reviewAllowsMerge([{...olderCreatedButNewerEdited,updated_at:'2026-12-28T09:00:00Z'},newerCreatedOldEdit],head),true);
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
  const pull = { number: 42, head: { sha, repo: { id: 123 } }, base: { ref: 'main', sha:'c'.repeat(40), repo: { id: 123 } } };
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
  const pr={number:42,state:'open',head:{sha,repo,ref:'feature/current'},base:{ref:'main',repo,sha:'c'.repeat(40)}};
  const ci={name:'CI',event:'pull_request',conclusion:'success',head_sha:sha,head_branch:pr.head.ref,head_repository:repo,pull_requests:[pr]};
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
  const {liveReviewTarget,invalidateStaleReviews}=await import('../scripts/ci-codex-review.mjs');
  const sha='a'.repeat(40), stale='b'.repeat(40), base='c'.repeat(40), advanced='d'.repeat(40), repo={id:123,full_name:'owner/repo'};
  const pr={number:42,state:'open',head:{sha,repo,ref:'feature/current'},base:{ref:'main',repo,sha:'c'.repeat(40)}};
  const run={id:7,workflow_id:5,name:'CI',event:'pull_request',status:'completed',conclusion:'success',head_sha:sha,head_branch:pr.head.ref,head_repository:repo,pull_requests:[pr]};
  const jobs=['Tests (Node 22)','Tests (Node 24)','Docker smoke test','Browser language and audio','Required checks'].map(name=>({name,status:'completed',conclusion:'success'}));
  let scenario='green'; const writes=[];
  const root='/repos/owner/repo';
  const server=createServer(async(req,res)=>{
    const path=new URL(req.url,'http://localhost').pathname;
    let input='';for await(const chunk of req)input+=chunk;
    let main=scenario==='main-advanced'?advanced:base;
    const actualPR=scenario==='stale-pr-base'?{...pr,base:{...pr.base,sha:stale}}:pr;
    let body=path===root+'/pulls/42'?actualPR:path===root+'/pulls'?[actualPR]:path===root+'/git/ref/heads/main'?{object:{sha:main}}:path===root+`/compare/${main}...${sha}`?{behind_by:scenario==='main-advanced'||scenario==='behind'?1:0,merge_base_commit:{sha:scenario==='main-advanced'?base:main}}:path===root+'/actions/workflows/ci.yml'?{id:5}:path===root+'/actions/workflows/ci.yml/runs'?{workflow_runs:scenario==='new-red'?[run,{...run,id:8,conclusion:'failure'}]:scenario==='forged-workflow'?[{...run,workflow_id:6}]:scenario==='stale-ci-base'?[{...run,pull_requests:[{...pr,base:{...pr.base,sha:stale}}]}]:[run]}:path===root+'/actions/runs/7/jobs'?{jobs:scenario==='missing-job'?jobs.slice(1):jobs}:null;
    if(path===root+`/statuses/${sha}`&&req.method==='POST'){writes.push(JSON.parse(input));body={state:'failure'};}
    if(!body){res.writeHead(404);res.end();return;}
    res.setHeader('content-type','application/json');res.end(JSON.stringify(body));
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const saved={GITHUB_API_URL:process.env.GITHUB_API_URL,GITHUB_REPOSITORY:process.env.GITHUB_REPOSITORY,GH_TOKEN:process.env.GH_TOKEN,GITHUB_SHA:process.env.GITHUB_SHA};
  Object.assign(process.env,{GITHUB_API_URL:`http://127.0.0.1:${server.address().port}`,GITHUB_REPOSITORY:'owner/repo',GH_TOKEN:'fixture-token',GITHUB_SHA:base});
  try {
    const event={repository:repo,workflow_run:run};
    assert.deepEqual(await liveReviewTarget(event),{number:42,sha,base});
    // An authentic but delayed comment is a hint only; current exact CI decides.
    const refresh={action:'edited',repository:repo,issue:{number:42,pull_request:{}},comment:summary({...review,commit_sha:stale})};
    assert.deepEqual(await liveReviewTarget(refresh),{number:42,sha,base});
    const oldRun={...run,head_sha:stale,pull_requests:[{...pr,head:{sha:stale,repo}}]};
    assert.deepEqual(await liveReviewTarget({repository:repo,workflow_run:oldRun}),{number:42,sha,base});
    // The old comment itself can never approve the current head.
    assert.equal(reviewAllowsMerge([refresh.comment],sha),false);
    for (scenario of ['new-red','forged-workflow','missing-job','stale-ci-base','stale-pr-base','behind','main-advanced']) await assert.rejects(liveReviewTarget(event));
    scenario='green';
    await assert.rejects(liveReviewTarget({...event,workflow_run:{...run,head_sha:stale}}));
    await assert.rejects(liveReviewTarget({...refresh,comment:{...refresh.comment,user:{...bot,id:4}}}));
    const push={repository:repo,ref:'refs/heads/main',after:advanced};
    scenario='main-advanced';
    await invalidateStaleReviews(push,advanced,'https://github.com/owner/repo/actions/runs/123');
    assert.deepEqual(writes,[{state:'failure',context:'Codex review complete',description:'Main advanced; exact-base CI required',target_url:'https://github.com/owner/repo/actions/runs/123'}]);
    // Old push cannot overwrite a newer exact success; green evidence needs no invalidation.
    scenario='green';
    await invalidateStaleReviews({...push,after:base},base,'https://github.com/owner/repo/actions/runs/124');
    await invalidateStaleReviews(push,advanced,'https://github.com/owner/repo/actions/runs/123');
    await invalidateStaleReviews(push,base,'https://github.com/owner/repo/actions/runs/125');
    assert.equal(writes.length,1);
    // Same head but stale run base is not authoritative, even if PR base API is current.
    scenario='stale-ci-base';
    await invalidateStaleReviews({...push,after:base},base,'https://github.com/owner/repo/actions/runs/124');
    assert.equal(writes.length,2);
    assert.ok(writes.every(w=>w.state==='failure'));
  } finally {
    for(const [key,value] of Object.entries(saved)){if(value===undefined)delete process.env[key];else process.env[key]=value;}
    server.close();await once(server,'close');
  }
});
