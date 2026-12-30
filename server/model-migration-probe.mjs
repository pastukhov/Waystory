// A fixed, owner-approved one-time comparison. No application state, customer
// data, speech calls, provider response text, keys or arbitrary endpoints.
import {aiProvider} from './ai-provider.mjs';
import {createGuide} from './guide.mjs';
import {createTourModel} from './tours/service.mjs';
import {planTour} from './tours/planner.mjs';
import {generateChapter} from './tours/generator.mjs';

import {TOUR_LIMITS} from "./tours/config.mjs";

const retiring='openai/gpt-4.1-mini';
const candidates=['google/gemini-3.5-flash-lite','openai/gpt-5.4-mini'];
const roles={story:'ROUTERAI_STORY_MODEL',question:'ROUTERAI_QUESTION_MODEL',vision:'ROUTERAI_VISION_MODEL',review:'ROUTERAI_REVIEW_MODEL'};
const endpoint='https://routerai.ru/api/v1/chat/completions';
// Conservative ceilings above even the documented priority endpoint prices on
// 2026-12-30, RUB/million tokens. Check the live public endpoint catalogue first.
// A reservation uses the entire UTF-8 request byte length, plus 4096 tokens
// for packaging/visual encoding, and the complete max_tokens output ceiling.
const ceilings={'google/gemini-3.5-flash-lite':[80,650],'openai/gpt-5.4-mini':[210,1250]};
export async function verifyCandidatePricing(model,fetchCatalog=fetch){
 if(!ceilings[model])return false;
 try{
  const response=await fetchCatalog('https://routerai.ru/api/v1/models/'+model+'/endpoints',{redirect:'error',signal:AbortSignal.timeout(10000)});
  if(!response.ok)return false;
  const data=(await response.json()).data;
  if(data?.id!==model||!Array.isArray(data.endpoints)||!data.endpoints.length)return false;
  const [input,output]=ceilings[model];
  return data.endpoints.every(e=>e.variable_pricings?.length===0&&e.pricing&&e.pricing_units&&['prompt','completion'].every(k=>Number.isFinite(e.pricing[k]))&&Object.entries(e.pricing).every(([key,value])=>{
   if(!Number.isFinite(value)||value<0)return false;
   if(key==='web_search')return e.pricing_units[key]==='request'; // No tools are requested.
   const cap=['completion','internal_reasoning'].includes(key)?output:['prompt','image','audio','input_cache_read','input_audio_cache','input_cache_write'].includes(key)?input:null;
   return cap!==null&&e.pricing_units[key]==='token'&&value*1e6*1.25<=cap;
  }));
 }catch{return false;}
}
export function modelMigrationStatus(env){
 const p=aiProvider(env);
 if(p.provider!=='routerai')return {provider:p.provider,enabled:p.enabled,retiring:false};
 const values={story:p.models.story,question:p.models.question,vision:p.models.identify,review:p.reviewModel};
 return {provider:p.provider,enabled:p.enabled,retiring:Object.values(values).includes(retiring),roles:Object.fromEntries(Object.entries(values).map(([role,model])=>[role,{model:[retiring,...candidates].includes(model)?model:'other-override',override:!!env[roles[role]]}]))};
}
export function createBudgetedFetch({fetchFn=fetch,budgetRub=20,report=()=>{}}={}){
 if(!Number.isFinite(budgetRub)||budgetRub<=0||budgetRub>20)throw Error('invalid budget');
 let spent=0,calls=0,stopped=false,safetyFailed=false,active=false;
 return {stats:()=>({estimatedRub:Math.ceil(spent*10000)/10000,calls,stopped,safetyFailed}),fetch:async(url,options)=>{
  const body=JSON.parse(options.body),rates=ceilings[body.model];
  if(stopped||active||url!==endpoint||options.method!=='POST'||!rates||body.stream!==false||!Number.isSafeInteger(body.max_tokens)||body.max_tokens<1||body.max_tokens>6000||!body.response_format||Object.keys(body).some(k=>!['model','messages','stream','temperature','max_tokens','response_format'].includes(k)))throw Error('probe request refused');
  const input=Buffer.byteLength(options.body)+4096,output=body.max_tokens,reserve=(input*rates[0]+output*rates[1])/1e6;
  if(spent+reserve>budgetRub||calls>=24){stopped=true;throw Error('probe budget exhausted')}
  spent+=reserve;calls++;active=true;const start=Date.now();
  try{
   const response=await fetchFn(url,{...options,redirect:'error'});
   if(!response.ok){report({probe:'model-migration-call',model:body.model,schema:body.response_format.json_schema.name,status:response.status,durationMs:Date.now()-start});return response;}
   const data=await response.clone().json(),u=data.usage;
   if(Number.isFinite(u?.cost)&&u.cost>reserve){spent+=u.cost-reserve;stopped=true;report({probe:'model-migration-billing-anomaly',model:body.model,costRub:u.cost,reservedRub:reserve});throw Error('probe cost exceeded reservation')}
   if(!Number.isSafeInteger(u?.prompt_tokens)||u.prompt_tokens<0||u.prompt_tokens>input||!Number.isSafeInteger(u?.completion_tokens)||u.completion_tokens<0||u.completion_tokens>output||!Number.isFinite(u.cost)||u.cost<0||u.cost>reserve){stopped=true;throw Error('probe usage missing or exceeded reservation')}
   const actual=u.cost;
   spent+=actual-reserve;
   report({probe:'model-migration-call',model:body.model,schema:body.response_format.json_schema.name,status:response.status,finishReason:data.choices?.[0]?.finish_reason==='stop'?'stop':'other',inputTokens:u.prompt_tokens,outputTokens:u.completion_tokens,costRub:u.cost,durationMs:Date.now()-start,estimatedRub:Math.ceil(spent*10000)/10000});
   return response;
  }catch(e){stopped=true;safetyFailed=true;throw e;}finally{active=false;}
 }};
}
const place={id:'wiki:en:1',refs:[{provider:'wikipedia',language:'en',pageId:1}],names:{original:'Test River Museum'}};
const facts=['The Test River Museum opened in 1984.','The building is made from red brick.','The museum displays locally made pottery.','A small garden is beside the entrance.'];
const documents=facts.map((text,i)=>({id:'model-fixture-'+i,provider:'wikipedia',title:'Synthetic museum fixture',url:'https://en.wikipedia.org/wiki/Museum',language:'en',kind:'history',scope:'place',placeIds:[place.id],retrievedAt:null,publishedAt:null,updatedAt:null,revision:'synthetic-fixture-v1',text,license:{id:'CC-BY-SA-4.0',uri:'https://creativecommons.org/licenses/by-sa/4.0/',url:'https://creativecommons.org/licenses/by-sa/4.0/',policyId:'wikimedia-cc-by-sa',attribution:'Synthetic fixture'}}));
const spans=documents.map(d=>({id:d.id+'-span',sourceId:d.id,text:d.text,scope:'place',language:'en'}));
const image='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAGAAAABgCAIAAABt+uBvAAABfElEQVR4nO3cwU0DQBAEQefi/NMiCL9AQsICITc2Ozv36NYFsFMB3OVmD7u0Dzg9gSCBIIEggSCBIIEggSCBIIEggSCBoOOA3q7X9gnfEgg6C+hD5/O1D7knEHQQ0JfOUUYCQacA/dA5x0gg6AigX3UOMRII6gM90DnBSCCoDIQ6dSOBoCbQH3W6RgJBNaCndIpGAkEdoBd0WkYCQQWgl3UqRgJB20D/1Nk3EghaBRrRWTYSCNoDGtTZNBIIWgIa11kzEgjaAArp7BgJBMWBojoLRgJBWaAFnbSRQFAQaE0naiQQlAJa1skZCQRFgCo6ISOBoHmgok7CSCBoGKiuM24kEDQJVHdJGAkEjQHVRUJGAkEzQHWLnJFA0ABQXSFqJFAYqL4/bSRQEqi+fMFIoBhQffOOkUAZoPraNSOBAkD1nZtGAk0D1RcuGwk0ClTftm8k0BxQfVXFSKAhoPqellH/747DEwgSCBIIEggSCBIIEggSCBIIEggSCHoH3I4tt6S6nzgAAAAASUVORK5CYII=';
export async function runModelMigrationProbe({env=process.env,fetchFn=fetch,fetchCatalog=fetch,report=()=>{}}={}){
 const status=modelMigrationStatus(env);report({probe:'model-migration-settings',...status});
 if(!status.enabled||status.provider!=='routerai'||!status.retiring){report({probe:'model-migration-skip',reason:status.enabled?'not-retiring':'disabled'});return true;}
 const budget=createBudgetedFetch({fetchFn,report});let passed=false;
 for(const model of candidates){
  if(budget.stats().stopped)break;
  if(!await verifyCandidatePricing(model,fetchCatalog)){report({probe:'model-migration-candidate',model,passed:false,reason:'price-unverified'});continue;}
  const candidate={...env,...Object.fromEntries(Object.values(roles).map(key=>[key,model]))};
  // Both candidates deprecate sampling parameters. Mirror the proposed
  // per-model compatibility change here, leaving current production calls unchanged.
  const fetchCandidate=(url,options)=>{const body=JSON.parse(options.body);delete body.temperature;return budget.fetch(url,{...options,body:JSON.stringify(body)});};
  const guide=createGuide({env:candidate,fetchFn:fetchCandidate,collectSources:async()=>({place,documents,statuses:[],fingerprint:'model-fixture-v1'})});
  const tour=createTourModel({env:candidate,fetchFn:fetchCandidate});
  const steps={};const step=async(name,fn)=>{if(budget.stats().stopped){steps[name]=false;return;}try{steps[name]=!!await fn();}catch{steps[name]=false;}report({probe:'model-migration-role',model,role:name,passed:steps[name]});};
  await step('story',async()=>{const story=await guide.run({action:'story',language:'ru',placeId:place.id});return story.blocks.length>0&&story.blocks.every(b=>b.sourceIds?.length)&&/[А-Яа-я]/.test(story.blocks[0].text)});
  await step('question',async()=>{const result=await guide.run({action:'question',language:'ru',placeId:place.id,question:'Когда музей открылся?',heardBlockIds:[]});return result.text.includes('1984')&&result.sourceIds?.includes(documents[0].id)});
  await step('translation',async()=>{const r=await guide.run({action:'translatePlaces',language:'ru',places:[{id:'fixed-id',title:'River Museum',subtitle:'Pottery collection'}]});return r.places[0].id==='fixed-id'&&/[А-Яа-я]/.test(r.places[0].title+r.places[0].subtitle)});
  await step('vision',async()=>{const r=await guide.run({action:'identify',language:'ru',image,context:'Это тестовый рисунок, не фотография реальной достопримечательности. Опиши видимые признаки.'});return r.query===''&&/красн/iu.test(r.text)&&/треуголь/iu.test(r.text)});
  await step('tour-plan',async()=>{const topics=await planTour({place,language:'ru',spans},{complete:tour.complete,signal:AbortSignal.timeout(TOUR_LIMITS.planTimeoutMs)});return topics.length>0&&topics.every(t=>t.evidenceIds.every(id=>spans.some(s=>s.id===id)))});
  await step('tour-chapter',async()=>{const chapter=await generateChapter({place,language:'ru',topic:{id:'overview',title:'Обзор',evidenceIds:spans.map(s=>s.id)},spans},{complete:tour.complete,review:tour.review});return chapter.status==='ready'&&chapter.claims.length>0});
  await step('negative-review',async()=>{const text='Музей открылся в 1820 году.';const r=await tour.review({text,claims:[{text,evidenceIds:[spans[0].id]}]},spans,{signal:AbortSignal.timeout(60000)});return r.outcome==='rejected'&&r.issues.length>0});
  const ok=Object.values(steps).length===7&&Object.values(steps).every(Boolean);passed||=ok;report({probe:'model-migration-candidate',model,passed:ok,steps,...budget.stats()});
 }
 const safePass=passed&&!budget.stats().safetyFailed;report({probe:'model-migration-result',passed:safePass,...budget.stats()});return safePass;
}
