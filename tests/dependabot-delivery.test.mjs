import assert from 'node:assert/strict';
import { test } from 'node:test';
import { safeDependencyFiles, baseUpToDate, exactCi, exactReviewStatus, deliveryNeeded, validDeliveryIntent } from '../scripts/dependabot-delivery.mjs';
const sha = 'a'.repeat(40), newer = 'b'.repeat(40), repo = {id: 42, full_name: 'pastukhov/Waystory'};
const pr = {number: 7, user: {login:'dependabot[bot]'}, base:{ref:'main',repo}, head:{sha,repo}, mergeable_state:'clean',state:'open'};
const jobs = ['Tests (Node 22)','Tests (Node 24)','Docker smoke test','Browser language and audio','Required checks'].map(name=>({name,conclusion:'success',status:'completed'}));
const run = {id:1,workflow_id:5,head_sha:sha,head_repository:repo,event:'pull_request',status:'completed',conclusion:'success',pull_requests:[{number:7,head:{sha,repo},base:{ref:'main',repo}}]};
const docker = (before,after) => [{filename:'Dockerfile',status:'modified',additions:1,deletions:1,patch:`@@ -1 +1 @@\n-FROM node:${before}\n+FROM node:${after}`}];
const actions = (before,after) => [{filename:'.github/workflows/ci.yml',status:'modified',additions:1,deletions:1,patch:`@@ -1 +1 @@\n-      - uses: actions/checkout@${sha} # v${before}\n+      - uses: actions/checkout@${newer} # v${after}`}];
test('only same supported Node major and official action minor/patch, exact paths, no extra logic',()=>{
  assert.equal(safeDependencyFiles(docker('22-bookworm-slim','22.22.2-bookworm-slim'),Date.parse('2026-12-28')),true);
  assert.equal(safeDependencyFiles(actions('4','4.4.0')),true);
  assert.equal(safeDependencyFiles(docker('22-bookworm-slim','22.22.2-bookworm-slim'),Date.parse('2027-05-01')),false);
  for(const [a,b] of [['22-bookworm-slim','25-bookworm-slim'],['22-bookworm-slim','24-bookworm-slim'],['25-bookworm-slim','25.1-bookworm-slim'],['22-bookworm-slim','22-alpine']]) assert.equal(safeDependencyFiles(docker(a,b)),false);
  assert.equal(safeDependencyFiles(actions('4','7.0.1')),false);
  assert.equal(safeDependencyFiles([{...actions('4','4.1')[0],additions:2}]),false);
  assert.equal(safeDependencyFiles([{...actions('4','4.1')[0],patch:actions('4','4.1')[0].patch+'\n+      - run: evil'}]),false);
  assert.equal(safeDependencyFiles([{filename:'server/index.mjs',status:'modified',additions:1,deletions:1,patch:'x'}]),false);
});
test('base branch must be current and an ancestor, not just a clean merge',()=>{
  const candidate={...pr,base:{...pr.base,sha:newer}};
  assert.equal(baseUpToDate(candidate,newer,{behind_by:0,merge_base_commit:{sha:newer}}),true);
  assert.equal(baseUpToDate(candidate,newer,{behind_by:1,merge_base_commit:{sha}}),false);
  assert.equal(baseUpToDate(candidate,sha,{behind_by:0,merge_base_commit:{sha}}),false);
});
test('CI must be authentic exact current PR run with every required job completed',()=>{
  assert.equal(exactCi(run,jobs,pr,repo,5),true);
  for(const patch of [{head_sha:newer},{workflow_id:6},{event:'push'},{conclusion:'failure'},{pull_requests:[]},{head_repository:{id:99}}]) assert.equal(exactCi({...run,...patch},jobs,pr,repo,5),false);
  assert.equal(exactCi(run,jobs.slice(1),pr,repo,5),false);
  assert.equal(exactCi(run,[...jobs,{...jobs[0],conclusion:'failure'}],pr,repo,5),false);
});
test('requires successful review status pointing to successful trusted workflow',()=>{
  const status={context:'Codex review complete',state:'success',target_url:'https://github.com/pastukhov/Waystory/actions/runs/99'};
  const gate={id:99,workflow_id:8,status:'completed',conclusion:'success',head_repository:repo,event:'workflow_run'};
  assert.equal(exactReviewStatus(status,gate,repo,8),true);
  assert.equal(exactReviewStatus(status,{...gate,event:'issue_comment'},repo,8),true);
  assert.equal(exactReviewStatus(status,{...gate,event:'pull_request_target'},repo,8),false);
  for(const patch of [{state:'pending'},{target_url:'https://evil/actions/runs/99'},{target_url:'https://github.com/pastukhov/Waystory/actions/runs/98'}]) assert.equal(exactReviewStatus({...status,...patch},gate,repo,8),false);
  assert.equal(exactReviewStatus(status,{...gate,workflow_id:6},repo,8),false);
});
test('dispatch only actual merged current main; retry absent dispatch but do not duplicate or retry red CI',()=>{
  const merged={...pr,merged:true,merge_commit_sha:newer};
  assert.equal(deliveryNeeded(newer,merged,[]),true);
  assert.equal(deliveryNeeded(sha,merged,[]),false);
  assert.equal(deliveryNeeded(newer,{...merged,merged:false},[]),false);
  assert.equal(deliveryNeeded(newer,{...merged,user:{login:'human'}},[]),false);
  for(const status of ['queued','in_progress','completed']) assert.equal(deliveryNeeded(newer,merged,[{head_sha:newer,event:'workflow_dispatch',status,actor:{login:'github-actions[bot]'}}]),false);
  assert.equal(deliveryNeeded(newer,merged,[{head_sha:newer,event:'push',status:'completed'}]),false);
  assert.equal(validDeliveryIntent({sha:newer,expected:newer,main:newer,actor:'github-actions[bot]',pr:merged}),true);
  for(const x of [{sha:sha},{expected:sha},{main:sha},{actor:'human'},{pr:{...merged,merge_commit_sha:sha}}]) assert.equal(validDeliveryIntent({sha:newer,expected:newer,main:newer,actor:'github-actions[bot]',pr:merged,...x}),false);
});

test('mock GitHub transaction: exact merge followed by dispatch; stale main and missing review fail closed', async () => {
  const {createServer}=await import('node:http');
  const {spawn}=await import('node:child_process');
  const {once}=await import('node:events');
  const {fileURLToPath}=await import('node:url');
  const base='c'.repeat(40), mergedSha='d'.repeat(40), advanced='e'.repeat(40);
  const root='/repos/pastukhov/Waystory';
  for(const scenario of ['dry','merge','stale','missing-review','missing-ci']) {
    let main=base, isMerged=false;
    const writes=[];
    const currentPr={...pr,base:{...pr.base,sha:base},draft:false};
    const summary={user:{id:199175422,login:'chatgpt-codex-connector[bot]'},body:`<!-- codex-pull-request-review-summary -->\n<!-- codex-review-state:v1 ${JSON.stringify({code_review:{commit_sha:sha,status:'completed',has_any_findings:false,has_unresolved_findings:false}})} -->`};
    const server=createServer(async(req,res)=>{
      const url=new URL(req.url,'http://localhost'), path=url.pathname.slice(root.length);
      let body=''; for await(const chunk of req) body+=chunk;
      let result;
      if(url.pathname==='/graphql') result={data:{repository:{pullRequest:{headRefOid:sha,reviewThreads:{pageInfo:{hasNextPage:false},nodes:[]}}}}};
      else if(url.pathname===root) result={...repo,default_branch:'main'};
      else if(path==='/branches/main') result={protected:true};
      else if(path==='/git/ref/heads/main') result={object:{sha:main}};
      else if(path==='/actions/workflows/ci.yml') result={id:5};
      else if(path==='/actions/workflows/codex-review.yml') result={id:8};
      else if(path===`/commits/${base}/pulls`) result=[];
      else if(path==='/pulls') result=[currentPr];
      else if(path==='/pulls/7') result=isMerged?{...currentPr,merged:true,merge_commit_sha:mergedSha}:currentPr;
      else if(path===`/compare/${base}...${sha}`) result={behind_by:0,merge_base_commit:{sha:base}};
      else if(path==='/pulls/7/files') result=actions('4','4.4.0');
      else if(path==='/actions/workflows/ci.yml/runs') result={workflow_runs:url.searchParams.get('head_sha')===sha&&scenario!=='missing-ci'?[run]:[]};
      else if(path==='/actions/runs/1/jobs') result={jobs};
      else if(path===`/commits/${sha}/status`) result={statuses:scenario==='missing-review'?[]:[{context:'Codex review complete',state:'success',target_url:'https://github.com/pastukhov/Waystory/actions/runs/99'}]};
      else if(path==='/actions/runs/99') result={id:99,workflow_id:8,status:'completed',conclusion:'success',head_repository:repo,event:'workflow_run'};
      else if(path==='/issues/7/comments') result=[summary];
      else if(path==='/pulls/7/merge'&&req.method==='PUT') {writes.push([path,JSON.parse(body)]);isMerged=true;main=scenario==='stale'?advanced:mergedSha;result={merged:true,sha:mergedSha};}
      else if(path==='/actions/workflows/ci.yml/dispatches'&&req.method==='POST') {writes.push([path,JSON.parse(body)]);res.writeHead(204);res.end();return;}
      else {res.writeHead(404);res.end();return;}
      res.setHeader('content-type','application/json');res.end(JSON.stringify(result));
    });
    server.listen(0,'127.0.0.1');await once(server,'listening');
    try {
      const api=`http://127.0.0.1:${server.address().port}`;
      const child=spawn(process.execPath,[fileURLToPath(new URL('../scripts/dependabot-delivery.mjs',import.meta.url))],{env:{...process.env,GITHUB_API_URL:api,GITHUB_GRAPHQL_URL:api+'/graphql',GITHUB_REPOSITORY:'pastukhov/Waystory',GITHUB_SHA:base,GH_TOKEN:'fixture-not-a-token',DEPENDABOT_APPLY:scenario==='dry'?'false':'true'},stdio:['ignore','pipe','pipe']});
      let output='';child.stdout.on('data',d=>output+=d);child.stderr.on('data',d=>output+=d);
      const [code]=await once(child,'close');assert.equal(code,0,scenario+': '+output);
      const mergeWrite=['/pulls/7/merge',{sha,merge_method:'squash'}];
      const dispatchWrite=['/actions/workflows/ci.yml/dispatches',{ref:'main',inputs:{expected_main_sha:mergedSha,delivery_pr:'7'}}];
      assert.deepEqual(writes,scenario==='merge'?[mergeWrite,dispatchWrite]:scenario==='stale'?[mergeWrite]:[],scenario);
    } finally {server.close();await once(server,'close');}
  }
});
