import { pathToFileURL } from 'node:url';
import { reviewAllowsMerge, reviewThreads } from './ci-codex-review.mjs';
import { shaOk, baseUpToDate, exactCi } from './ci-evidence.mjs';
export { baseUpToDate, exactCi } from './ci-evidence.mjs';
const dependabotUser = 49699333;
const bot = pr => pr?.user?.id===dependabotUser && pr.user.login==='dependabot[bot]' && pr.user.type==='Bot' && pr?.base?.ref==='main';
const actionLine = /^\s*- uses: (actions\/(?:checkout|setup-node))@([a-f0-9]{40})\s+# v(\d+)\.(\d+)\.(\d+)\s*$/;
const dockerLine = /^FROM node:(22|24)\.(\d+)\.(\d+)-bookworm-slim(?:@sha256:([a-f0-9]{64}))?$/;
// Node Release Working Group schedule: https://github.com/nodejs/Release/blob/main/schedule.json
const nodeEnd = {22: Date.parse('2027-04-30T00:00:00Z'), 24: Date.parse('2028-04-30T00:00:00Z')};
function isPatch(before,after,re,now) {
  if(!before||!after) return false;
  if(re===actionLine) return before[1]===after[1] && before[2]!==after[2]
    && before[3]===after[3] && before[4]===after[4] && Number(after[5])>Number(before[5]);
  return before[1]===after[1] && before[2]===after[2] && now < nodeEnd[before[1]]
    && Number(after[3])>Number(before[3]) && Boolean(before[4])===Boolean(after[4]);
}
export function safeDependencyFiles(files, now=Date.now()) {
  return files.length > 0 && files.every(file => {
    if (file.status !== 'modified' || !file.patch) return false;
    const re = file.filename === 'Dockerfile' ? dockerLine : /^\.github\/workflows\/[^/]+\.ya?ml$/.test(file.filename) ? actionLine : null;
    if (!re) return false;
    const before = file.patch.split('\n').filter(l=>l.startsWith('-')).map(l=>l.slice(1).match(re));
    const after = file.patch.split('\n').filter(l=>l.startsWith('+')).map(l=>l.slice(1).match(re));
    return before.length === file.deletions && after.length === file.additions && before.length > 0 && before.length === after.length && before.every((m,i)=>isPatch(m,after[i],re,now));
  });
}
export function signedBotCommits(pr,commits) {
  return bot(pr) && pr.head?.ref?.startsWith('dependabot/') && Number.isSafeInteger(pr.commits) && pr.commits>0 && commits.length===pr.commits
    && commits.at(-1)?.sha===pr.head.sha && commits.every(c=>shaOk(c.sha) && c.author?.id===dependabotUser && c.author.login==='dependabot[bot]'
      && (c.committer?.id===19864447 && c.committer.login==='web-flow' || c.committer?.id===dependabotUser && c.committer.login==='dependabot[bot]')
      && c.commit?.verification?.verified===true && c.commit.verification.reason==='valid');
}
export function exactDeployment(run,jobs,main,repo,workflowId) {
  return run?.workflow_id===workflowId && run.head_sha===main && run.head_branch==='main' && run.head_repository?.id===repo.id
    && run.event==='workflow_run' && run.status==='completed' && run.conclusion==='success'
    && ['Qualify tested main delivery','deploy'].every(name=>jobs.filter(j=>j.name===name).length===1 && jobs.some(j=>j.name===name&&j.status==='completed'&&j.conclusion==='success'));
}
export function exactReviewStatus(status,gate,repo,workflowId,base) {
  return status?.context === 'Codex review complete' && status.state === 'success'
    && status.target_url === `https://github.com/${repo.full_name}/actions/runs/${gate?.id}`
    && shaOk(base) && gate?.head_sha===base && gate.workflow_id === workflowId && gate.head_repository?.id === repo.id
    && ['workflow_run','issue_comment'].includes(gate.event) && gate.status === 'completed' && gate.conclusion === 'success';
}
export function deliveryNeeded(main,pr,runs) {
  return shaOk(main) && bot(pr) && pr.merged === true && pr.merge_commit_sha === main
    && !runs.some(r=>r.head_sha===main && (r.event==='push' || (r.event==='workflow_dispatch' && r.actor?.login==='github-actions[bot]' && r.deliveryIntent!=='skipped')));
}
export function validDeliveryIntent({sha,expected,main,actor,pr}) {
  return shaOk(sha) && sha===expected && sha===main && actor==='github-actions[bot]' && bot(pr) && pr.merged===true && pr.merge_commit_sha===sha;
}
async function api(path, method='GET', payload) {
  const response = await fetch(`${process.env.GITHUB_API_URL}/${path}`, {
    method, headers:{Authorization:`Bearer ${process.env.GH_TOKEN}`,Accept:'application/vnd.github+json','X-GitHub-Api-Version':'2022-11-28'},
    ...(payload ? {body:JSON.stringify(payload)} : {}), signal:AbortSignal.timeout(20000),
  });
  if (!response.ok) throw new Error(`${method} ${path}: HTTP ${response.status}`);
  return response.status===204 ? null : response.json();
}
async function pages(path,key) {
  const items=[];
  for(let page=1; page<=20; page++) {
    const result=await api(`${path}${path.includes('?')?'&':'?'}per_page=100&page=${page}`);
    const batch=key?result[key]:result; items.push(...batch);
    if(batch.length<100) return items;
  }
  throw new Error('Pagination limit exceeded');
}
async function main() {
  const fullName=process.env.GITHUB_REPOSITORY, root=`repos/${fullName}`, [owner,name]=fullName.split('/');
  const repo=await api(root);
  if (fullName!=='pastukhov/Waystory' || repo.default_branch!=='main') throw new Error('Wrong repository');
  const mainSha=async()=> (await api(`${root}/git/ref/heads/main`)).object.sha;
  const upToDate=async(pr)=>{
    const main=await mainSha();
    return baseUpToDate(pr,main,await api(`${root}/compare/${main}...${pr.head.sha}`));
  };
  if(process.argv[2]!=='--intent' && !(await api(`${root}/branches/main`)).protected) throw new Error('Main is not protected');
  const getPr=n=>api(`${root}/pulls/${n}`);
  if(process.argv[2]==='--intent') {
    const n=Number(process.env.DELIVERY_PR);
    if(!Number.isSafeInteger(n)||n<1) throw new Error('Invalid delivery PR');
    const pr=await getPr(n);
    if(!validDeliveryIntent({sha:process.env.GITHUB_SHA,expected:process.env.EXPECTED_MAIN_SHA,main:await mainSha(),actor:process.env.GITHUB_ACTOR,pr})) throw new Error('Invalid or stale Dependabot delivery intent');
    console.log('Verified exact merged Dependabot main revision'); return;
  }
  const apply=process.env.DEPENDABOT_APPLY==='true';
  const ci=await api(`${root}/actions/workflows/ci.yml`), review=await api(`${root}/actions/workflows/codex-review.yml`), deploy=await api(`${root}/actions/workflows/deploy.yml`);
  const current=await mainSha();
  if(apply && process.env.GITHUB_SHA!==current) throw new Error('Merge workflow no longer runs current trusted main');
  // Repair a missing post-merge dispatch after a previous transient error.
  const dispatch=async(pr,expected)=>{
    const actual=await mainSha();
    const runs=await pages(`${root}/actions/workflows/ci.yml/runs?head_sha=${expected}`,'workflow_runs');
    for (const run of runs) if(run.event==='workflow_dispatch' && run.actor?.login==='github-actions[bot]' && run.status==='completed') {
      const jobs=await pages(`${root}/actions/runs/${run.id}/jobs`,'jobs');
      run.deliveryIntent=jobs.find(j=>j.name==='Dependabot delivery intent')?.conclusion;
    }
    if(actual!==expected || !deliveryNeeded(actual,pr,runs) || await mainSha()!==expected) return;
    console.log(`Dispatch required for merged PR #${pr.number}, ${expected}`);
    if(apply) await api(`${root}/actions/workflows/ci.yml/dispatches`,'POST',{ref:'main',inputs:{expected_main_sha:expected,delivery_pr:String(pr.number)}});
  };
  for(const candidate of await pages(`${root}/commits/${current}/pulls`)) {
    const pr=await getPr(candidate.number);
    if(bot(pr)&&pr.merged&&pr.merge_commit_sha===current) await dispatch(pr,current);
  }
  const deployed=async()=>{
    const actual=await mainSha();
    if(actual!==current) return false;
    const runs=await pages(`${root}/actions/workflows/deploy.yml/runs?head_sha=${actual}`,'workflow_runs');
    for(const run of runs.sort((a,b)=>b.id-a.id)) {
      const jobs=await pages(`${root}/actions/runs/${run.id}/jobs`,'jobs');
      // A completed, explicitly unqualified no-op is not a production attempt.
      // Missing/ambiguous jobs, pending runs and failed qualifying runs still block.
      const names=['Qualify tested main delivery','deploy'];
      const skipped=run.workflow_id===deploy.id && run.head_sha===actual && run.head_branch==='main'
        && run.head_repository?.id===repo.id && run.event==='workflow_run' && run.status==='completed'
        && ['success','skipped'].includes(run.conclusion)
        && names.every(name=>jobs.filter(j=>j.name===name).length===1
          && jobs.some(j=>j.name===name && j.status==='completed' && j.conclusion==='skipped'));
      if(skipped) continue;
      return exactDeployment(run,jobs,actual,repo,deploy.id);
    }
    return false;
  };
  if(!await deployed()) {
    console.log('Current main production deployment not proven; do not merge next dependency');
    return;
  }
  const eligible=async(pr)=>{
    if(!bot(pr)||pr.state!=='open'||pr.draft||pr.head.repo?.id!==repo.id||pr.base.repo?.id!==repo.id||pr.mergeable_state!=='clean'||!shaOk(pr.head.sha)||!await upToDate(pr)) return false;
    if(!signedBotCommits(pr,await pages(`${root}/pulls/${pr.number}/commits`))||!safeDependencyFiles(await pages(`${root}/pulls/${pr.number}/files`))) return false;
    const sha=pr.head.sha;
    const ciRuns=await pages(`${root}/actions/workflows/ci.yml/runs?event=pull_request&head_sha=${sha}`,'workflow_runs');
    // Do not fall back to an older successful rerun if a newer one failed or is pending.
    const run=ciRuns.sort((a,b)=>b.id-a.id)[0];
    if(!run || !exactCi(run,await pages(`${root}/actions/runs/${run.id}/jobs`,'jobs'),pr,repo,ci.id)) return false;
    const status=(await api(`${root}/commits/${sha}/status`)).statuses.find(s=>s.context==='Codex review complete');
    const match=status?.target_url?.match(/^https:\/\/github\.com\/pastukhov\/Waystory\/actions\/runs\/(\d+)$/);
    if(!match || status.state!=='success') return false;
    if(!exactReviewStatus(status,await api(`${root}/actions/runs/${match[1]}`),repo,review.id,pr.base.sha)) return false;
    const comments=await pages(`${root}/issues/${pr.number}/comments`);
    const {head,threads}=await reviewThreads(owner,name,pr.number);
    return head===sha && reviewAllowsMerge(comments,sha,threads);
  };
  for(const candidate of await pages(`${root}/pulls?state=open&base=main`)) {
    if(!bot(candidate)) continue;
    let pr=await getPr(candidate.number);
    if(!await eligible(pr)) continue;
    const sha=pr.head.sha;
    console.log(`Eligible #${pr.number}, ${sha}`);
    if(!apply) continue;
    // Refresh all current evidence after the eligibility scan and delivery proof.
    pr=await getPr(pr.number);
    if(pr.head.sha!==sha||!await deployed()||!await eligible(pr)) continue;
    const fresh=await getPr(pr.number);
    if(fresh.state!=='open'||fresh.draft||fresh.head.sha!==sha||fresh.mergeable_state!=='clean'||!await upToDate(fresh)) continue;
    // Expected head, no force/admin/bypass. Native branch protection remains authoritative.
    const merged=await api(`${root}/pulls/${pr.number}/merge`,'PUT',{sha,merge_method:'squash'});
    if(!merged.merged||!shaOk(merged.sha)) throw new Error('Merge was not confirmed');
    const readback=await getPr(pr.number);
    if(!readback.merged||readback.merge_commit_sha!==merged.sha) throw new Error('Merge readback mismatch');
    await dispatch(readback,merged.sha);
    break; // At most one merge per run; each next PR needs fresh strict CI.
  }
}
if(import.meta.url===pathToFileURL(process.argv[1]).href) await main();
