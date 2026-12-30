import assert from 'node:assert/strict';
import { test } from 'node:test';
import { safeDependencyFiles, signedBotCommits, baseUpToDate, exactCi, exactReviewStatus, deliveryNeeded, validDeliveryIntent, exactDeployment } from '../scripts/dependabot-delivery.mjs';
const sha = 'a'.repeat(40), newer = 'b'.repeat(40), repo = {id: 42, full_name: 'pastukhov/Waystory'};
const base='c'.repeat(40), botUser={id:49699333,login:'dependabot[bot]',type:'Bot'};
const pr = {number:7,user:botUser,commits:1,base:{ref:'main',repo,sha:base},head:{sha,repo,ref:'dependabot/github_actions/actions/checkout-4.4.1'},mergeable_state:'clean',state:'open'};
const signed=[{sha,author:botUser,committer:{id:19864447,login:'web-flow'},commit:{verification:{verified:true,reason:'valid'}}}];
const jobs = ['Tests (Node 22)','Tests (Node 24)','Docker smoke test','Browser language and audio','Required checks'].map(name=>({name,conclusion:'success',status:'completed'}));
const run = {id:1,workflow_id:5,head_sha:sha,head_branch:pr.head.ref,head_repository:repo,event:'pull_request',status:'completed',conclusion:'success',pull_requests:[{number:7,head:{sha,repo,ref:pr.head.ref},base:{ref:'main',repo,sha:base}}]};
const docker = (before,after) => [{filename:'Dockerfile',status:'modified',additions:1,deletions:1,patch:`@@ -1 +1 @@\n-FROM node:${before}\n+FROM node:${after}`}];
const actions = (before,after) => [{filename:'.github/workflows/ci.yml',status:'modified',additions:1,deletions:1,patch:`@@ -1 +1 @@\n-      - uses: actions/checkout@${sha} # v${before}\n+      - uses: actions/checkout@${newer} # v${after}`}];
test('only explicit same major/minor patch increases and supported Node releases; reject ambiguous floating labels',()=>{
  const now=Date.parse('2026-12-28');
  assert.equal(safeDependencyFiles(docker('22.22.1-bookworm-slim','22.22.2-bookworm-slim'),now),true);
  assert.equal(safeDependencyFiles(actions('4.4.0','4.4.1')),true);
  assert.equal(safeDependencyFiles(docker('22.22.1-bookworm-slim','22.22.2-bookworm-slim'),Date.parse('2027-05-01')),false);
  for(const [a,b] of [['22-bookworm-slim','22.22.2-bookworm-slim'],['22.22.0-bookworm-slim','22.23.0-bookworm-slim'],['22.22.1-bookworm-slim','25.1.1-bookworm-slim'],['22.22.1-bookworm-slim','24.1.1-bookworm-slim'],['25.1.1-bookworm-slim','25.1.2-bookworm-slim'],['22.22.1-bookworm-slim','22.22.2-alpine']]) assert.equal(safeDependencyFiles(docker(a,b)),false);
  for(const [a,b] of [['4','4.4.0'],['4.4.0','4.5.0'],['4.4.1','4.4.0'],['4.4.0','7.0.1'],['4.4.0','4.4.0']]) assert.equal(safeDependencyFiles(actions(a,b)),false);
  assert.equal(safeDependencyFiles([{...actions('4.4.0','4.4.1')[0],additions:2}]),false);
  assert.equal(safeDependencyFiles([{...actions('4.4.0','4.4.1')[0],patch:actions('4.4.0','4.4.1')[0].patch+'\n+      - run: evil'}]),false);
  assert.equal(safeDependencyFiles([{filename:'server/index.mjs',status:'modified',additions:1,deletions:1,patch:'x'}]),false);
});
test('requires actual Dependabot bot identity and every signed commit ending at exact head',()=>{
  assert.equal(signedBotCommits(pr,signed),true);
  assert.equal(signedBotCommits({...pr,user:{...botUser,id:1}},signed),false);
  assert.equal(signedBotCommits({...pr,head:{...pr.head,ref:'fake'}},signed),false);
  assert.equal(signedBotCommits({...pr,commits:2},signed),false);
  assert.equal(signedBotCommits(pr,[{...signed[0],sha:newer}]),false);
  assert.equal(signedBotCommits(pr,[{...signed[0],author:{...botUser,id:1}}]),false);
  assert.equal(signedBotCommits(pr,[{...signed[0],committer:{id:1,login:'human'}}]),false);
  assert.equal(signedBotCommits(pr,[{...signed[0],commit:{verification:{verified:false,reason:'unsigned'}}}]),false);
});
test('base branch must be current and an ancestor, not just a clean merge',()=>{
  const candidate={...pr,base:{...pr.base,sha:newer}};
  assert.equal(baseUpToDate(candidate,newer,{behind_by:0,merge_base_commit:{sha:newer}}),true);
  assert.equal(baseUpToDate(candidate,newer,{behind_by:1,merge_base_commit:{sha}}),false);
  assert.equal(baseUpToDate(candidate,sha,{behind_by:0,merge_base_commit:{sha}}),false);
});
test('CI must be authentic exact current PR run with every required job completed',()=>{
  assert.equal(exactCi(run,jobs,pr,repo,5),true);
  const runtime={...jobs[0],name:'Tests (Dockerfile Node)'};
  assert.equal(exactCi(run,[runtime,...jobs.slice(2)],pr,repo,5),true);
  assert.equal(exactCi(run,[runtime,...jobs.slice(1)],pr,repo,5),false);
  assert.equal(exactCi(run,[{...runtime,conclusion:'failure'},...jobs.slice(2)],pr,repo,5),false);
  for(const patch of [{head_sha:newer},{workflow_id:6},{event:'push'},{conclusion:'failure'},{pull_requests:[]},{pull_requests:[run.pull_requests[0],run.pull_requests[0]]},{pull_requests:[{...run.pull_requests[0],base:{...run.pull_requests[0].base,sha:newer}}]},{head_repository:{id:99}}]) assert.equal(exactCi({...run,...patch},jobs,pr,repo,5),false);
  assert.equal(exactCi(run,jobs.slice(1),pr,repo,5),false);
  assert.equal(exactCi(run,[...jobs,{...jobs[0],conclusion:'failure'}],pr,repo,5),false);
});
test('requires successful review status pointing to successful trusted workflow',()=>{
  const status={context:'Codex review complete',state:'success',target_url:'https://github.com/pastukhov/Waystory/actions/runs/99'};
  const gate={id:99,workflow_id:8,head_sha:base,status:'completed',conclusion:'success',head_repository:repo,event:'workflow_run'};
  assert.equal(exactReviewStatus(status,gate,repo,8,base),true);
  assert.equal(exactReviewStatus(status,{...gate,event:'issue_comment'},repo,8,base),true);
  assert.equal(exactReviewStatus(status,{...gate,event:'pull_request_target'},repo,8,base),false);
  for(const patch of [{state:'pending'},{target_url:'https://evil/actions/runs/99'},{target_url:'https://github.com/pastukhov/Waystory/actions/runs/98'}]) assert.equal(exactReviewStatus({...status,...patch},gate,repo,8,base),false);
  assert.equal(exactReviewStatus(status,{...gate,workflow_id:6},repo,8,base),false);
  assert.equal(exactReviewStatus(status,{...gate,head_sha:newer},repo,8,base),false);
});
test('dispatch only actual merged current main; retry absent dispatch but do not duplicate or retry red CI',()=>{
  const merged={...pr,merged:true,merge_commit_sha:newer};
  assert.equal(deliveryNeeded(newer,merged,[]),true);
  assert.equal(deliveryNeeded(sha,merged,[]),false);
  assert.equal(deliveryNeeded(newer,{...merged,merged:false},[]),false);
  assert.equal(deliveryNeeded(newer,{...merged,user:{login:'human'}},[]),false);
  for(const status of ['queued','in_progress','completed']) assert.equal(deliveryNeeded(newer,merged,[{head_sha:newer,event:'workflow_dispatch',status,actor:{login:'github-actions[bot]'}}]),false);
  assert.equal(deliveryNeeded(newer,merged,[{head_sha:newer,event:'push',status:'completed'}]),false);
  const unrelated={head_sha:newer,event:'workflow_dispatch',status:'completed',actor:{login:'github-actions[bot]'},deliveryIntent:'skipped'};
  assert.equal(deliveryNeeded(newer,merged,[unrelated]),true);
  assert.equal(deliveryNeeded(newer,merged,[{...unrelated,deliveryIntent:'failure'}]),false);
  assert.equal(deliveryNeeded(newer,merged,[{...unrelated,deliveryIntent:'success'}]),false);
  assert.equal(validDeliveryIntent({sha:newer,expected:newer,main:newer,actor:'github-actions[bot]',pr:merged}),true);
  for(const x of [{sha:sha},{expected:sha},{main:sha},{actor:'human'},{pr:{...merged,merge_commit_sha:sha}}]) assert.equal(validDeliveryIntent({sha:newer,expected:newer,main:newer,actor:'github-actions[bot]',pr:merged,...x}),false);
});

test('next dependency merge requires successful actual deployment of current main',()=>{
  const deploy={id:10,workflow_id:9,head_sha:base,head_branch:'main',head_repository:repo,event:'workflow_run',status:'completed',conclusion:'success'};
  const jobs=['Qualify tested main delivery','deploy'].map(name=>({name,status:'completed',conclusion:'success'}));
  assert.equal(exactDeployment(deploy,jobs,base,repo,9),true);
  assert.equal(exactDeployment({...deploy,head_sha:newer},jobs,base,repo,9),false);
  assert.equal(exactDeployment({...deploy,conclusion:'failure'},jobs,base,repo,9),false);
  assert.equal(exactDeployment(deploy,jobs.slice(0,1),base,repo,9),false);
  assert.equal(exactDeployment(deploy,[jobs[0],{...jobs[1],conclusion:'skipped'}],base,repo,9),false);
});

test('mock GitHub transaction: merge with separate credentials and no dispatch; stale main and missing review fail closed', async () => {
  const {createServer}=await import('node:http');
  const {spawn}=await import('node:child_process');
  const {once}=await import('node:events');
  const {fileURLToPath}=await import('node:url');
  const base='c'.repeat(40), mergedSha='d'.repeat(40), advanced='e'.repeat(40);
  const root='/repos/pastukhov/Waystory';
  for(const scenario of ['dry','merge','no-token','stale','missing-review','missing-ci','stale-ci-base','unsigned','no-deploy','review-rerun','ci-rerun','recovery-unrelated','recovery-red','unrelated-deploy','failed-deploy','pending-deploy']) {
    const recovery=scenario.startsWith('recovery-');
    let main=base,isMerged=recovery,reviewReads=0,ciReads=0;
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
      else if(path==='/actions/workflows/deploy.yml') result={id:9};
      else if(path==='/actions/workflows/deploy.yml/runs') {const deployed={id:10,workflow_id:9,head_sha:base,head_branch:'main',head_repository:repo,event:'workflow_run',status:'completed',conclusion:'success'};result={workflow_runs:scenario==='no-deploy'||recovery?[]:scenario.endsWith('-deploy')?[{...deployed,id:12,status:scenario==='pending-deploy'?'in_progress':'completed',conclusion:scenario==='failed-deploy'?'failure':'success'},deployed]:[deployed]};}
      else if(path==='/actions/runs/12/jobs') result={jobs:['Qualify tested main delivery','deploy'].map((name,i)=>({name,status:scenario==='pending-deploy'?'in_progress':'completed',conclusion:scenario==='unrelated-deploy'?'skipped':i===0?'success':'failure'}))};
      else if(path==='/actions/runs/10/jobs') result={jobs:['Qualify tested main delivery','deploy'].map(name=>({name,status:'completed',conclusion:'success'}))};
      else if(path===`/commits/${base}/pulls`) result=recovery?[currentPr]:[];
      else if(path==='/pulls') result=[currentPr];
      else if(path==='/pulls/7') result=isMerged?{...currentPr,merged:true,merge_commit_sha:recovery?base:mergedSha}:currentPr;
      else if(path===`/compare/${base}...${sha}`) result={behind_by:0,merge_base_commit:{sha:base}};
      else if(path==='/pulls/7/files') result=actions('4.4.0','4.4.1');
      else if(path==='/pulls/7/commits') result=scenario==='unsigned'?[{...signed[0],commit:{verification:{verified:false,reason:'unsigned'}}}]:signed;
      else if(path==='/actions/workflows/ci.yml/runs') {
        if(url.searchParams.get('head_sha')===sha&&scenario!=='missing-ci') {ciReads++;result={workflow_runs:[scenario==='stale-ci-base'?{...run,pull_requests:[{...run.pull_requests[0],base:{...run.pull_requests[0].base,sha:newer}}]}:scenario==='ci-rerun'&&ciReads>1?{...run,conclusion:'failure'}:run]};} else result={workflow_runs:recovery?[{id:11,head_sha:base,event:'workflow_dispatch',status:'completed',actor:{login:'github-actions[bot]'}}]:[]};
      }
      else if(path==='/actions/runs/1/jobs') result={jobs};
      else if(path==='/actions/runs/11/jobs') result={jobs:[{name:'Dependabot delivery intent',status:'completed',conclusion:scenario==='recovery-unrelated'?'skipped':'failure'}]};
      else if(path===`/commits/${sha}/status`) result={statuses:scenario==='missing-review'?[]:[{context:'Codex review complete',state:'success',target_url:'https://github.com/pastukhov/Waystory/actions/runs/99'}]};
      else if(path==='/actions/runs/99') result={id:99,workflow_id:8,head_sha:base,status:'completed',conclusion:'success',head_repository:repo,event:'workflow_run'};
      else if(path==='/issues/7/comments') {reviewReads++;result=scenario==='review-rerun'&&reviewReads>1?[{...summary,body:summary.body.replace('completed','running')}]:[summary];}
      else if(path==='/pulls/7/merge'&&req.method==='PUT') {assert.equal(req.headers.authorization,'Bearer fixture-merge');writes.push([path,JSON.parse(body)]);isMerged=true;main=scenario==='stale'?advanced:mergedSha;result={merged:true,sha:mergedSha};}
      else if(path==='/actions/workflows/ci.yml/dispatches'&&req.method==='POST') {writes.push([path,JSON.parse(body)]);res.writeHead(204);res.end();return;}
      else {res.writeHead(404);res.end();return;}
      res.setHeader('content-type','application/json');res.end(JSON.stringify(result));
    });
    server.listen(0,'127.0.0.1');await once(server,'listening');
    try {
      const api=`http://127.0.0.1:${server.address().port}`;
      const child=spawn(process.execPath,[fileURLToPath(new URL('../scripts/dependabot-delivery.mjs',import.meta.url))],{env:{...process.env,GITHUB_API_URL:api,GITHUB_GRAPHQL_URL:api+'/graphql',GITHUB_REPOSITORY:'pastukhov/Waystory',GITHUB_SHA:base,GH_TOKEN:'fixture-not-a-token',DEPENDABOT_MERGE_TOKEN:scenario==='no-token'?'':'fixture-merge',DEPENDABOT_APPLY:scenario==='dry'?'false':'true'},stdio:['ignore','pipe','pipe']});
      let output='';child.stdout.on('data',d=>output+=d);child.stderr.on('data',d=>output+=d);
      const [code]=await once(child,'close');assert.equal(code,scenario==='no-token'?1:0,scenario+': '+output);
      if(scenario==='no-token')assert.match(output,/dedicated merge token/);
      const mergeWrite=['/pulls/7/merge',{sha,merge_method:'squash'}];
      assert.deepEqual(writes,['merge','unrelated-deploy','stale'].includes(scenario)?[mergeWrite]:[],scenario);
    } finally {server.close();await once(server,'close');}
  }
});
