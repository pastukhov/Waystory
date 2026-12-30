// Review uses trusted main code, so recognize the next CI layout before switching.
const matrixJobs = ['Tests (Node 22)', 'Tests (Node 24)'];
const runtimeJob = 'Tests (Dockerfile Node)';
const sharedJobs = ['Docker smoke test', 'Browser language and audio', 'Required checks'];
export const shaOk = sha => /^[a-f0-9]{40}$/.test(sha);
export function baseUpToDate(pr,main,compare) {
  return shaOk(main) && pr.base?.sha===main && compare?.behind_by===0 && compare.merge_base_commit?.sha===main;
}
export function exactCi(run,jobs,pr,repo,workflowId) {
  const matrix = jobs.some(j=>matrixJobs.includes(j.name));
  if(matrix && jobs.some(j=>j.name===runtimeJob)) return false;
  const requiredJobs = [...sharedJobs,...(matrix?matrixJobs:[runtimeJob])];
  const [candidate]=run?.pull_requests??[];
  return run?.workflow_id === workflowId && run.head_sha === pr.head.sha && run.head_branch===pr.head.ref && run.head_repository?.id === repo.id
    && run.event === 'pull_request' && run.status === 'completed' && run.conclusion === 'success'
    && run.pull_requests?.length===1 && candidate.number===pr.number && candidate.head?.sha===pr.head.sha
    && candidate.head?.repo?.id===repo.id && candidate.head?.ref===pr.head.ref && candidate.base?.ref==='main' && candidate.base?.repo?.id===repo.id
    && shaOk(pr.base?.sha) && candidate.base?.sha===pr.base.sha
    && requiredJobs.every(name=>jobs.filter(j=>j.name===name).length===1 && jobs.some(j=>j.name===name && j.status==='completed' && j.conclusion==='success'));
}
