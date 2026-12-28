import { pathToFileURL } from 'node:url';
import { reviewAllowsMerge, reviewThreads } from './ci-codex-review.mjs';
const requiredJobs = ['Tests (Node 22)', 'Tests (Node 24)', 'Docker smoke test', 'Browser language and audio', 'Required checks'];
const shaOk = sha => /^[a-f0-9]{40}$/.test(sha);
const bot = pr => pr?.user?.login === 'dependabot[bot]' && pr?.base?.ref === 'main';
const actionLine = /^\s*- uses: (actions\/(?:checkout|setup-node))@[a-f0-9]{40}\s+# v(\d+)(?:\.\d+){0,2}\s*$/;
const dockerLine = /^FROM node:(22|24)(?:\.\d+){0,2}-bookworm-slim(?:@sha256:[a-f0-9]{64})?$/;
// Node Release Working Group schedule: https://github.com/nodejs/Release/blob/main/schedule.json
const nodeEnd = {22: Date.parse('2027-04-30T00:00:00Z'), 24: Date.parse('2028-04-30T00:00:00Z')};
export function safeDependencyFiles(files, now=Date.now()) {
  return files.length > 0 && files.every(file => {
    if (file.status !== 'modified' || !file.patch) return false;
    const re = file.filename === 'Dockerfile' ? dockerLine : /^\.github\/workflows\/[^/]+\.ya?ml$/.test(file.filename) ? actionLine : null;
    if (!re) return false;
    const before = file.patch.split('\n').filter(l=>l.startsWith('-')).map(l=>l.slice(1).match(re));
    const after = file.patch.split('\n').filter(l=>l.startsWith('+')).map(l=>l.slice(1).match(re));
    return before.length === file.deletions && after.length === file.additions && before.length > 0 && before.length === after.length && before.every((m,i)=>m && after[i] && m.slice(1).join('/') === after[i].slice(1).join('/') && (re!==dockerLine || now < nodeEnd[m[1]]));
  });
}
export function baseUpToDate(pr,main,compare) {
  return shaOk(main) && pr.base?.sha===main && compare?.behind_by===0 && compare.merge_base_commit?.sha===main;
}
export function exactCi(run,jobs,pr,repo,workflowId) {
  return run?.workflow_id === workflowId && run.head_sha === pr.head.sha && run.head_repository?.id === repo.id
    && run.event === 'pull_request' && run.status === 'completed' && run.conclusion === 'success'
    && run.pull_requests?.some(p=>p.number === pr.number && p.head?.sha === pr.head.sha && p.head?.repo?.id === repo.id && p.base?.ref === 'main' && p.base?.repo?.id === repo.id)
    && requiredJobs.every(name=>jobs.filter(j=>j.name===name).length===1 && jobs.some(j=>j.name===name && j.status==='completed' && j.conclusion==='success'));
}
export function exactReviewStatus(status,gate,repo,workflowId) {
  return status?.context === 'Codex review complete' && status.state === 'success'
    && status.target_url === `https://github.com/${repo.full_name}/actions/runs/${gate?.id}`
    && gate?.workflow_id === workflowId && gate.head_repository?.id === repo.id
    && ['workflow_run','pull_request_target'].includes(gate.event) && gate.status === 'completed' && gate.conclusion === 'success';
}
export function deliveryNeeded(main,pr,runs) {
  return shaOk(main) && bot(pr) && pr.merged === true && pr.merge_commit_sha === main
    && !runs.some(r=>r.head_sha===main && (r.event==='push' || (r.event==='workflow_dispatch' && r.actor?.login==='github-actions[bot]')));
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
  const ci=await api(`${root}/actions/workflows/ci.yml`), review=await api(`${root}/actions/workflows/codex-review.yml`);
  const current=await mainSha();
  if(apply && process.env.GITHUB_SHA!==current) throw new Error('Merge workflow no longer runs current trusted main');
  // Repair a missing post-merge dispatch after a previous transient error.
  const dispatch=async(pr,expected)=>{
    const actual=await mainSha();
    const runs=await pages(`${root}/actions/workflows/ci.yml/runs?head_sha=${expected}`,'workflow_runs');
    if(actual!==expected || !deliveryNeeded(actual,pr,runs)) return;
    console.log(`Dispatch required for merged PR #${pr.number}, ${expected}`);
    if(apply) await api(`${root}/actions/workflows/ci.yml/dispatches`,'POST',{ref:'main',inputs:{expected_main_sha:expected,delivery_pr:String(pr.number)}});
  };
  for(const candidate of await pages(`${root}/commits/${current}/pulls`)) {
    const pr=await getPr(candidate.number);
    if(bot(pr)&&pr.merged&&pr.merge_commit_sha===current) await dispatch(pr,current);
  }
  for(const candidate of await pages(`${root}/pulls?state=open&base=main`)) {
    if(!bot(candidate)) continue;
    let pr=await getPr(candidate.number);
    if(pr.draft || pr.head.repo?.id!==repo.id || pr.base.repo?.id!==repo.id || pr.mergeable_state!=='clean' || !shaOk(pr.head.sha) || !await upToDate(pr)) continue;
    const sha=pr.head.sha;
    if(!safeDependencyFiles(await pages(`${root}/pulls/${pr.number}/files`))) continue;
    const ciRuns=await pages(`${root}/actions/workflows/ci.yml/runs?event=pull_request&head_sha=${sha}`,'workflow_runs');
    // Do not fall back to an older successful rerun if a newer one failed or is pending.
    const run=ciRuns.sort((a,b)=>b.id-a.id)[0];
    if(!run || !exactCi(run,await pages(`${root}/actions/runs/${run.id}/jobs`,'jobs'),pr,repo,ci.id)) continue;
    const status=(await api(`${root}/commits/${sha}/status`)).statuses.find(s=>s.context==='Codex review complete');
    const match=status?.target_url?.match(/^https:\/\/github\.com\/pastukhov\/Waystory\/actions\/runs\/(\d+)$/);
    if(!match || status.state!=='success') continue;
    if(!exactReviewStatus(status,await api(`${root}/actions/runs/${match[1]}`),repo,review.id)) continue;
    const comments=await pages(`${root}/issues/${pr.number}/comments`);
    const {head,threads}=await reviewThreads(owner,name,pr.number);
    if(head!==sha || !reviewAllowsMerge(comments,sha,threads)) continue;
    pr=await getPr(pr.number);
    if(pr.state!=='open'||pr.draft||pr.head.sha!==sha||!await upToDate(pr)||pr.mergeable_state!=='clean') continue;
    console.log(`Eligible #${pr.number}, ${sha}`);
    if(!apply) continue;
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
