import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {generateChapter,coveredFactKey} from '../server/tours/generator.mjs';
import {createTours,createTourModel,createTourCollector} from '../server/tours/service.mjs';
import {createTourStore} from '../server/tours/store.mjs';
import {createTourJobs} from '../server/tours/jobs.mjs';
import {buildEvidenceSpans} from '../server/sources/spans.mjs';
import {licenseFor,registerSourcePolicy} from '../server/sources/policies.mjs';

const place={id:'wiki:ru:173387',names:{original:'Кусково'}};
const docs=['Кусково — музей. Дворец построен в XVIII веке.','Парк украшен прудами.','В музее хранится керамика.'].map((text,i)=>({id:'d'+i,revision:'1',text,scope:'place',language:'ru',title:'Кусково',url:'https://ru.wikipedia.org/?curid=173387',license:licenseFor('wikimedia-cc-by-sa','Wikipedia')}));
const spans=buildEvidenceSpans(docs);
const topic={id:'history',title:'История',evidenceIds:[spans[0].id]};
const answer=(text='Дворец построен в XVIII веке.',ids=[spans[0].id],language='ru')=>({language,text,evidenceIds:ids,claims:[{text,evidenceIds:ids}]});
const supported=async()=>({outcome:'supported',issues:[]});
test('chapter producer uses bounded compact refs and maps to unchanged canonical evidence before review',async()=>{
 const snapshot=JSON.stringify(spans),canonical=spans[0].id;
 assert.match(canonical,/^[a-f0-9]{64}$/);
 let reviews=0;
 const c=await generateChapter({place,language:'ru',topic,spans,previousChapters:[{status:'ready',claims:[{text:'Ранее подтверждено.',evidenceIds:[spans[2].id]}]}]}, {
  complete:async request=>{
   const payload=JSON.parse(request.messages[1].content),properties=request.schema.schema.properties;
   assert.deepEqual(payload.spans.map(s=>s.id),['e1']);
   assert.deepEqual(payload.topic.evidenceIds,['e1']);
   assert.deepEqual(properties.segments.items.properties.evidenceIds.items.enum,['e1']);
   for(const span of spans)assert.ok(!JSON.stringify(request).includes(span.id));
   assert.ok(!JSON.stringify(request).includes(topic.id));
   return wireAnswer('Дворец построен в XVIII веке.',['e1']);
  },review:async(value,evidence)=>{reviews++;assert.deepEqual(value.claims,answer().claims);assert.deepEqual(value.previousClaims,[{text:'Ранее подтверждено.',evidenceIds:[spans[2].id]}]);assert.deepEqual(evidence,[spans[0]]);return supported()}
 });
 assert.equal(c.status,'ready');assert.equal(reviews,1);assert.deepEqual(c.evidenceIds,[canonical]);assert.deepEqual(c.coveredFactKeys,[coveredFactKey(answer().claims[0])]);assert.equal(JSON.stringify(spans),snapshot);
});
test('compact evidence refs reject unknown, canonical injection, duplicate and spoken refs before review',async()=>{
 for(const bad of [wireAnswer('Факт.',['e2']),wireAnswer('Факт.',[spans[0].id]),wireAnswer('Факт.',['e1','e1']),wireAnswer('Факт.',[1]),{...wireAnswer('Факт.',['e1']),segments:[{text:'Факт.',evidenceIds:['e2']}]},wireAnswer('Факт.',['toString']),wireAnswer('Факт e1.',['e1'])]){
  let reviews=0;const c=await generateChapter({place,language:'ru',topic,spans},{complete:async()=>bad,review:async()=>{reviews++;return supported()}});assert.equal(reviews,0);assert.equal(c.status,'failed');
 }
});
const wireAnswer=(text='Дворец построен в XVIII веке.',ids=['e1'],language='ru')=>({language,segments:[{text,evidenceIds:ids}]});
test('chapter uses only topic spans and previous verified claims, and calculates duration',async()=>{
 const chapter=await generateChapter({place,language:'ru',topic,spans,previousChapters:[{status:'ready',text:'PRIVATE FULL CHAPTER',claims:[{text:'Ранее подтверждено.',evidenceIds:[spans[2].id]}]}]}, {complete:async request=>{const payload=JSON.parse(request.messages[1].content);assert.deepEqual(payload.spans.map(s=>s.id),['e1']);assert.ok(!JSON.stringify(request).includes('PRIVATE FULL CHAPTER'));return wireAnswer()},review:supported});
 assert.equal(chapter.status,'ready');assert.equal(chapter.estimatedSeconds,2);assert.deepEqual(chapter.coveredFactKeys,[coveredFactKey(answer().claims[0])]);
});
test('semantic contradiction regenerates once with issues, and repeated rejection fails only chapter',async()=>{
 let calls=0;const c=await generateChapter({place,language:'ru',topic,spans},{complete:async request=>{calls++;if(calls===2)assert.match(JSON.stringify(request),/contradiction/);return wireAnswer()},review:async()=>({outcome:'rejected',issues:[{claimIndex:0,reason:'contradiction'}]})});
 assert.equal(calls,2);assert.equal(c.status,'failed');assert.equal(c.error.code,'verification_failed');
});
test('exact duplicate claims require regeneration instead of repeat-filled audio',async()=>{
 let calls=0;const c=await generateChapter({place,language:'ru',topic,spans,previousChapters:[{status:'ready',claims:answer().claims,coveredFactKeys:[coveredFactKey(answer().claims[0])]}]},{complete:async()=>{calls++;return wireAnswer()},review:()=>assert.fail('duplicate before review')});
 assert.equal(calls,2);assert.equal(c.status,'insufficient');
});
test('reviewer rejects a semantic paraphrase and regeneration uses a different supported fact',async()=>{
 let generations=0,reviews=0;
 const c=await generateChapter({place,language:'ru',topic,spans,previousChapters:[{status:'ready',claims:answer().claims}]},{complete:async request=>{generations++;if(generations===2)assert.match(JSON.stringify(request),/duplicate_claim/);return wireAnswer(generations===1?'Дворец возведён в восемнадцатом столетии.':'Кусково — музей.')},review:async value=>{reviews++;assert.deepEqual(value.previousClaims,answer().claims);return reviews===1?{outcome:'rejected',issues:[{claimIndex:0,reason:'duplicate_claim'}]}:supported()}});
 assert.equal(c.status,'ready');assert.equal(generations,2);assert.equal(reviews,2);assert.equal(c.text,'Кусково — музей.');
});
test('invalid structured output, language, segment bounds and spoken service IDs never become ready',async()=>{
 for(const bad of [{...wireAnswer(),language:'en'},wireAnswer('English prose with a wrong declared language.'),wireAnswer('Ф'.repeat(6001)),wireAnswer('Факт',['unknown']),{language:'ru',segments:[]},{...wireAnswer(),extra:'unknown'},wireAnswer('Дворец '+spans[0].id)]){
 const c=await generateChapter({place,language:'ru',topic,spans},{complete:async()=>bad,review:()=>assert.fail('invalid before review')});assert.equal(c.status,'failed');
 }
});
test('foreign source is retained in original language while generated chapter is Russian',async()=>{
 const foreign=spans.map(s=>({...s,language:'fr',text:'Le palais date du XVIIIe siècle.'}));
 const c=await generateChapter({place,language:'ru',topic,spans:foreign},{complete:async request=>{assert.match(JSON.stringify(request),/Le palais/);return wireAnswer()},review:async(chapter,input)=>{assert.equal(input[0].language,'fr');return supported()}});assert.equal(c.status,'ready');
});
test('missing place evidence is insufficient without paid work; deadline abort stops work',async()=>{
 const c=await generateChapter({place,language:'ru',topic,spans:[]},{complete:()=>assert.fail()});assert.equal(c.status,'insufficient');assert.equal(c.error.code,'insufficient_evidence');
 const stopped=await generateChapter({place,language:'ru',topic,spans},{complete:()=>assert.fail(),signal:AbortSignal.abort()});assert.equal(stopped.error.code,'provider_timeout');
});
function fixture(overrides={}){
 const db=new DatabaseSync(':memory:'),store=createTourStore({db}),jobs=createTourJobs({store});let calls=0;
 const service=createTours({store,jobs,research:async()=>({documents:docs,spans,fingerprint:'fixture'}),resolvePlace:async()=>place,complete:async request=>{calls++;return request.schema.name==='tour_plan'?{topics:JSON.parse(request.messages[1].content).spans.map((s,i)=>({title:['История','Парк','Коллекции'][i],summary:'Тема экскурсии.',evidenceIds:[s.id],status:'available',reason:null}))}:wireAnswer()},review:supported,consume:async()=>{},...overrides});
 return {db,store,jobs,service,calls:()=>calls,async close(){await jobs.shutdown();db.close()}};
}
test('service exposes plan before overview; only overview starts automatically after plan releases slot',async()=>{
 let finish;const hold=new Promise(resolve=>{finish=resolve});const f=fixture({complete:async request=>request.schema.name==='tour_plan'?{topics:JSON.parse(request.messages[1].content).spans.map((s,i)=>({title:['История','Парк','Коллекции'][i],summary:'Тема экскурсии.',evidenceIds:[s.id],status:'available',reason:null}))}:hold});
 try {const start=await f.service.start('owner',{placeId:place.id,language:'ru'});await f.jobs.drain();await new Promise(resolve=>setImmediate(resolve));const tour=f.service.get('owner',start.tourId);assert.equal(tour.status,'ready');assert.equal(tour.topics.length,3);assert.equal(tour.chapters.length,4);assert.equal(tour.chapters[0].topicId,'overview');assert.equal(tour.chapters[0].status,'generating');assert.ok(tour.chapters.slice(1).every(c=>c.status==='planned'));assert.equal(f.service.get('other',start.tourId),null);finish(wireAnswer());await f.jobs.drain();const cached=await f.service.chapter('owner',start.tourId,'overview');assert.equal(cached.status,200);
 }finally{finish(wireAnswer());await f.close()}
});
test('ready chapter and existing plan cache hits cost zero model calls',async()=>{
 const f=fixture();try{const start=await f.service.start('a',{placeId:place.id,language:'ru'});await f.jobs.drain();await new Promise(resolve=>setImmediate(resolve));await f.jobs.drain();const n=f.calls();assert.equal((await f.service.chapter('a',start.tourId,'overview')).status,200);assert.equal((await f.service.start('a',{placeId:place.id,language:'ru'})).status,200);assert.equal(f.calls(),n)}finally{await f.close()}
});
test('model adapter verifies finish reason and stops auth failures without retries',async()=>{
 for(const status of [401,403,429]){
 let calls=0;const model=createTourModel({env:{AI_PROVIDER:'routerai',ROUTERAI_API_KEY:'fixture'},fetchFn:async()=>{calls++;return new Response('',{status})}});
 const c=await generateChapter({place,language:'ru',topic,spans},{complete:model.complete,review:model.review});assert.equal(calls,1);assert.equal(c.error.code,status===429?'budget_exhausted':'auth_required');
 }
 const model=createTourModel({env:{AI_PROVIDER:'routerai',ROUTERAI_API_KEY:'fixture'},fetchFn:async()=>Response.json({choices:[{finish_reason:'length',message:{content:JSON.stringify(wireAnswer())}}]})});await assert.rejects(model.complete({messages:[],schema:{name:'chapter',schema:{}},maxTokens:4500}),{code:'provider_error'});
});
test('service owns a shared five-call budget including technical reviewer repair and regeneration',async()=>{
 let posts=0,charges=0;const responses=[{topics:[{title:'История',summary:'История дворца.',evidenceIds:['e1'],status:'available',reason:null}]},wireAnswer(),null,{supported:false,issues:[{claimIndex:0,reason:'contradiction'}]},wireAnswer(),{supported:true,issues:[]}];
 const model=createTourModel({env:{AI_PROVIDER:'routerai',ROUTERAI_API_KEY:'fixture'},fetchFn:async()=>{posts++;const next=responses.shift();return Response.json({choices:[{finish_reason:next===null?'length':'stop',message:{content:JSON.stringify(next)}}]})}});
 const f=fixture({...model,consume:async()=>{charges++}});try{await f.service.start('a',{placeId:place.id,language:'ru'});await f.jobs.drain();await new Promise(resolve=>setImmediate(resolve));await f.jobs.drain();assert.equal(posts,6);assert.equal(charges,6);const tour=f.store.findActive('a',place.id,'ru');assert.equal(tour.chapters[0].status,'ready')}finally{await f.close()}
});
test('zero-TTL policy fails planning before any model call',async()=>{
 registerSourcePolicy('tour-no-retention',{allowModelInput:true,allowTextCache:false,ttlMs:0});const blocked=docs.map(d=>({...d,license:licenseFor('tour-no-retention','')}));const f=fixture({research:async()=>({documents:blocked,spans,fingerprint:'blocked'})});try{const start=await f.service.start('a',{placeId:place.id,language:'ru'});await f.jobs.drain();assert.equal(f.calls(),0);assert.equal(f.service.get('a',start.tourId).error.code,'source_unavailable')}finally{await f.close()}
});
test('Kuskovo prepares overview and three distinct verified themes sequentially',async()=>{
 const outputs=['Кусково — музей.','Дворец построен в XVIII веке.','Парк украшен прудами.','В музее хранится керамика.'];let charges=0;
 const f=fixture({consume:async()=>{charges++},complete:async request=>{
  if(request.schema.name==='tour_plan')return {topics:JSON.parse(request.messages[1].content).spans.map((s,i)=>({title:['История','Парк','Коллекции'][i],summary:'Тема экскурсии.',evidenceIds:[s.id],status:'available',reason:null}))};
  const payload=JSON.parse(request.messages[1].content),index=payload.topic.id==='overview'?0:spans.findIndex(s=>s.text===payload.spans[0].text)+1;
  return wireAnswer(outputs[index],payload.topic.evidenceIds.slice(0,1));
 }});
 try{const start=await f.service.start('a',{placeId:place.id,language:'ru'});await f.jobs.drain();await new Promise(resolve=>setImmediate(resolve));await f.jobs.drain();let tour=f.service.get('a',start.tourId);for(const t of tour.topics){await f.service.chapter('a',tour.id,t.id);await f.jobs.drain()}tour=f.service.get('a',tour.id);assert.ok(tour.chapters.every(c=>c.status==='ready'));assert.equal(new Set(tour.chapters.map(c=>c.text)).size,4);assert.equal(charges,5)}finally{await f.close()}
});
test('second technical repair is denied at shared call five before another upstream POST',async()=>{
 let posts=0,charges=0;const results=[{topics:[]},wireAnswer(),null,{supported:false,issues:[{claimIndex:0,reason:'contradiction'}]},wireAnswer(),null];
 const model=createTourModel({env:{AI_PROVIDER:'routerai',ROUTERAI_API_KEY:'fixture'},fetchFn:async()=>{posts++;const r=results.shift();return Response.json({choices:[{finish_reason:r===null?'length':'stop',message:{content:JSON.stringify(r)}}]})}});
 const f=fixture({...model,consume:async()=>{charges++}});try{const start=await f.service.start('a',{placeId:place.id,language:'ru'});await f.jobs.drain();await new Promise(resolve=>setImmediate(resolve));await f.jobs.drain();assert.equal(posts,6);assert.equal(charges,6);assert.equal(f.service.get('a',start.tourId).chapters[0].error.code,'budget_exhausted')}finally{await f.close()}
});
test('review upstream authorization errors retain auth_required and never regenerate',async()=>{
 for(const status of [401,403]){let posts=0;const model=createTourModel({env:{AI_PROVIDER:'routerai',ROUTERAI_API_KEY:'fixture'},fetchFn:async()=>{posts++;return posts===1?Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify(wireAnswer())}}]}):new Response('',{status})}});const c=await generateChapter({place,language:'ru',topic,spans},{complete:model.complete,review:model.review});assert.equal(posts,2);assert.equal(c.error.code,'auth_required');}
});
test('quota denial prevents paid POST and deadline exhaustion prevents review',async()=>{
 let posts=0;const f=fixture({consume:async()=>false,complete:()=>{posts++;assert.fail('denied quota')}});try{const start=await f.service.start('a',{placeId:place.id,language:'ru'});await f.jobs.drain();assert.equal(posts,0);assert.equal(f.service.get('a',start.tourId).error.code,'budget_exhausted')}finally{await f.close()}
 let tick=1;const c=await generateChapter({place,language:'ru',topic,spans},{now:()=>tick,deadline:10,complete:async()=>{tick=11;return wireAnswer()},review:()=>assert.fail('deadline exhausted')});assert.equal(c.error.code,'provider_timeout');
});
test('busy start does not leave a reusable planning tour without a job',async()=>{
 let finish;const f=fixture({research:()=>new Promise(resolve=>{finish=()=>resolve({documents:docs,spans,fingerprint:'fixture'})})});
 try{await f.service.start('a',{placeId:place.id,language:'ru'});await Promise.resolve();await assert.rejects(f.service.start('a',{placeId:'wd:Q1',language:'ru'}),{status:404});
 // A second distinct resolved place is rejected by the user job cap.
 const second=createTours({store:f.store,jobs:f.jobs,research:async()=>({documents:docs,spans,fingerprint:'fixture'}),resolvePlace:async id=>({...place,id}),complete:()=>assert.fail(),review:supported,consume:async()=>{}});
 await assert.rejects(second.start('a',{placeId:'wd:Q2',language:'ru'}),{code:'busy'});assert.equal(f.store.findActive('a','wd:Q2','ru'),null);
 }finally{finish?.();await f.close()}
});
test('snapshot loss across restart with changed sources refuses old evidence before model calls',async()=>{
 registerSourcePolicy('tour-volatile-snapshot',{allowModelInput:true,allowTextCache:false,allowOutputCache:true,ttlMs:604800000});const documents=docs.map(d=>({...d,license:licenseFor('tour-volatile-snapshot','owner')}));
 const f=fixture({research:async()=>({documents,spans:buildEvidenceSpans(documents),fingerprint:'original'})});try{const start=await f.service.start('a',{placeId:place.id,language:'ru'});await f.jobs.drain();await new Promise(resolve=>setImmediate(resolve));await f.jobs.drain();const store=createTourStore({db:f.db}),jobs=createTourJobs({store});let calls=0;const service=createTours({store,jobs,resolvePlace:async()=>place,research:async()=>({documents,spans,fingerprint:'changed'}),complete:()=>{calls++;assert.fail()},review:supported,consume:async()=>{}});const tour=service.get('a',start.tourId);await service.chapter('a',tour.id,tour.topics[0].id);await jobs.drain();assert.equal(calls,0);assert.equal(service.get('a',tour.id).chapters[1].error.code,'source_unavailable');const fresh=await service.start('a',{placeId:place.id,language:'ru'});assert.equal(fresh.status,202);assert.notEqual(fresh.tourId,tour.id);await jobs.shutdown()}finally{await f.close()}
});
test('unusable volatile topics allow a fresh explicitly requested tour after restart',async()=>{
 registerSourcePolicy('tour-volatile-output',{allowModelInput:true,allowTextCache:false,allowOutputCache:false,ttlMs:604800000});const documents=docs.map(d=>({...d,license:licenseFor('tour-volatile-output','owner')}));const f=fixture({research:async()=>({documents,spans,fingerprint:'original'})});
 try{const initial=await f.service.start('a',{placeId:place.id,language:'ru'});await f.jobs.drain();await new Promise(resolve=>setImmediate(resolve));await f.jobs.drain();const store=createTourStore({db:f.db}),jobs=createTourJobs({store});let calls=0;const service=createTours({store,jobs,resolvePlace:async()=>place,research:async()=>({documents,spans,fingerprint:'original'}),complete:async()=>{calls++;return {topics:[]}},review:supported,consume:async()=>{}});const next=await service.start('a',{placeId:place.id,language:'ru'});assert.notEqual(next.tourId,initial.tourId);assert.equal(next.status,202);assert.equal(store.get('a',initial.tourId).status,'failed');await jobs.shutdown();assert.equal(calls,0)}finally{await f.close()}
});
test('reservation rejected by byte cap leaves no orphan cached planning record',async()=>{
 const db=new DatabaseSync(':memory:'),store=createTourStore({db,maxStorageBytes:500}),jobs=createTourJobs({store});const service=createTours({store,jobs,resolvePlace:async()=>place,research:()=>assert.fail(),complete:()=>assert.fail(),consume:async()=>{}});
 try{for(let i=0;i<2;i++){await assert.rejects(service.start('a',{placeId:place.id,language:'ru'}),{code:'busy'});assert.equal(store.findActive('a',place.id,'ru'),null);assert.equal(store.stats().tours,0)}}finally{await jobs.shutdown();db.close()}
});
test('source invalidation stays within an exactly full logical byte cap',()=>{
 const db=new DatabaseSync(':memory:');try{const store=createTourStore({db});const tour=store.create('a',{placeId:place.id,language:'ru',status:'ready'});const cap=store.stats().bytes;const capped=createTourStore({db,maxStorageBytes:cap});capped.invalidate('a',tour.id);assert.ok(capped.stats().bytes<=cap);assert.equal(capped.get('a',tour.id).status,'failed')}finally{db.close()}
});
test('scheduled overview is safe after shutdown closes the database',async()=>{
 const f=fixture();await f.service.start('a',{placeId:place.id,language:'ru'});await f.jobs.drain();await f.close();await new Promise(resolve=>setImmediate(resolve));
});
test('tour collector enriches wiki-only place with official identity and preserves tour profile',async()=>{
 const wikiPlace={...place,refs:[{provider:'wikipedia',language:'ru',pageId:173387}]};let requests=0;
 const collect=createTourCollector({collect:async(p,o)=>{assert.equal(o.profile,'tour');return {place:p,documents:[{...docs[0],id:'wikipedia:ru:173387'}]}},request:async()=>{requests++;return {parse:{wikitext:{'*':'{{Официальный сайт|https://kuskovo.ru/}}'}}}}});
 const bundle=await collect(wikiPlace,{profile:'tour'});assert.equal(requests,1);assert.equal(bundle.documents[0].website,'https://kuskovo.ru/');assert.equal(bundle.documents[0].officialWebsite,true);
});

test('JSON provider wire compact refs reach whole chapter review as canonical hashes',async()=>{
 const bodies=[],model=createTourModel({env:{AI_PROVIDER:'routerai',ROUTERAI_API_KEY:'fixture'},fetchFn:async(_url,options)=>{
  const body=JSON.parse(options.body);bodies.push(body);
  return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify(body.response_format.json_schema.name==='tour_chapter'?wireAnswer('Дворец построен в XVIII веке.',['e1']):{supported:true,issues:[]})}}]});
 }});
 const c=await generateChapter({place,language:'ru',topic,spans},{complete:model.complete,review:model.review});
 assert.equal(c.status,'ready');assert.equal(bodies.length,2);
 assert.deepEqual(bodies[0].response_format.json_schema.schema.properties.segments.items.properties.evidenceIds.items.enum,['e1']);
 const reviewed=JSON.parse(bodies[1].messages[1].content);
 assert.deepEqual(reviewed.chapter.claims,answer().claims);assert.deepEqual(reviewed.spans,[spans[0]]);assert.equal(reviewed.chapter.text,c.text);
 assert.match(bodies[1].messages[0].content,/entire chapter/);
});

test('local refs are scoped to selected spans and ordinary Type1 and E1 prose remains valid',async()=>{
 for(const text of ['The Type1 museum is open.','The E1 route reaches the museum.']){
 const c=await generateChapter({place,language:'en',topic:{...topic,evidenceIds:[spans[1].id]},spans},{complete:async()=>wireAnswer(text,['e1'],'en'),review:supported});
 assert.equal(c.status,'ready');assert.deepEqual(c.evidenceIds,[spans[1].id]);
 }
});
test('Russian chapter prompts request ё without rewriting generated evidence claims',async()=>{for(const language of ['ru','en']){const text=language==='ru'?'Музей еще открыт.':'The museum is open.',chapter=await generateChapter({place,language,topic,spans},{complete:async request=>{assert.equal(request.messages[0].content.includes('write ё'),language==='ru');return wireAnswer(text,['e1'],language)},review:supported});assert.equal(chapter.text,text);assert.equal(chapter.claims[0].text,text)}});

test('only explicit retry of the displayed insufficient tour starts one new search',async()=>{
 const input={placeId:place.id,language:'ru'};
 let searches=0;
 const f=fixture({research:async()=>{searches++;return {documents:[],fingerprint:'empty'}}});
 try{
  const prior=f.store.create('a',{...input,status:'ready',chapters:[{topicId:'overview',status:'insufficient'}]});
  const start=retryTourId=>f.service.start('a',{...input,retryTourId});
  assert.equal((await start()).tourId,prior.id);
  assert.equal((await start('stale')).tourId,prior.id);
  const [a,b]=await Promise.all([start(prior.id),start(prior.id)]);
  assert.notEqual(a.tourId,prior.id);
  assert.equal(a.tourId,b.tourId);
  await f.jobs.drain();
  await new Promise(resolve=>setImmediate(resolve));
  await f.jobs.drain();
  assert.equal(searches,1);
 }finally{await f.close()}
});

test('reopening a cached verification failure allows explicit regeneration without losing neighbours or progress',async()=>{
 let reviews=0;
 const f=fixture({review:async()=>++reviews<=2?{outcome:'rejected',issues:[{claimIndex:0,reason:'unsupported_claim'}]}:supported()});
 try{
  const input={placeId:place.id,language:'ru'};
  const old=f.store.create('a',{...input,status:'ready',snapshot:{documents:docs},sourceFingerprint:'fixture',chapters:[
   {topicId:'overview',status:'failed',error:{code:'verification_failed',retryable:false}},
   {topicId:'park',status:'ready',text:'Парк украшен прудами.'}
  ]});
  const progress=f.store.saveProgress('a',old.id,{chapterId:'park',chunkIndex:0,offsetSeconds:0,completedChapterIds:['park']});
  const reopened=await f.service.start('a',input);
  assert.equal(reopened.tourId,old.id);assert.equal(f.calls(),0);
  assert.equal(reopened.tour.chapters[0].error.retryable,true);
  await assert.rejects(f.service.chapter('a',old.id,'overview'),{status:409});
  const retry=()=>f.service.chapter('a',old.id,'overview',{retry:true});
  await retry();await f.jobs.drain();
  const rejected=f.service.get('a',old.id).chapters[0];
  assert.equal(rejected.status,'failed');assert.equal(rejected.error.retryable,true);assert.equal(rejected.text,null);
  await retry();await f.jobs.drain();
  const recovered=f.service.get('a',old.id);
  assert.equal(reviews,3);assert.equal(recovered.chapters[0].status,'ready');
  assert.deepEqual(recovered.chapters[1],old.chapters[1]);assert.deepEqual(recovered.progress,progress);
  await assert.rejects(retry(),{status:409});
 }finally{await f.close()}
});

test('overview retry can recap a verified fact only after checking its own source spans',async()=>{
 const requests=[];
 const model=createTourModel({env:{AI_PROVIDER:'routerai',ROUTERAI_API_KEY:'fixture'},fetchFn:async(_,options)=>{
  const body=JSON.parse(options.body);requests.push(body);
  const output=body.response_format.json_schema.name==='tour_chapter'?wireAnswer():{supported:true,issues:[]};
  return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify(output)}}]});
 }});
 const f=fixture({complete:model.complete,review:model.review});
 try{
  const tour=f.store.create('a',{placeId:place.id,language:'ru',status:'ready',snapshot:{documents:docs},sourceFingerprint:'fixture',chapters:[
   {topicId:'overview',status:'failed',error:{code:'verification_failed',retryable:false}},
   {topicId:'history',status:'ready',...answer()}
  ]});
  await f.service.chapter('a',tour.id,'overview',{retry:true});await f.jobs.drain();
  const result=f.service.get('a',tour.id);
  assert.equal(result.chapters[0].status,'ready');
  assert.deepEqual(result.chapters[1],tour.chapters[1]);
  assert.deepEqual(requests.map(r=>r.response_format.json_schema.name),['tour_chapter','chapter_grounding']);
  const [writer,reviewer]=requests.map(r=>r.messages[0].content);
  assert.match(writer,/briefly recap/i);assert.doesNotMatch(writer,/avoid repeating previous/i);
  assert.match(reviewer,/brief recap/i);assert.doesNotMatch(reviewer,/reject semantic repetition or paraphrases/i);
  assert.match(reviewer,/each claim must be substantiated by its own evidenceIds/i);
  const {chapter,spans:reviewed}=JSON.parse(requests[1].messages[1].content);
  assert.deepEqual(chapter.previousClaims,answer().claims);
  assert.deepEqual(chapter.claims,answer().claims);assert.equal(reviewed[0].id,spans[0].id);
 }finally{await f.close()}
});

test('overview never treats past verification as evidence or ignores a grounding rejection',async()=>{
 const input={place,language:'ru',topic:{...topic,id:'overview'},spans,previousChapters:[{status:'ready',claims:answer().claims}]};
 let reviews=0;
 const rejected=await generateChapter(input,{complete:async()=>wireAnswer(),review:async()=>{
  reviews++;return {outcome:'rejected',issues:[{claimIndex:0,reason:'unsupported_claim'}]};
 }});
 assert.equal(reviews,2);assert.equal(rejected.error.code,'verification_failed');assert.equal(rejected.text,null);
 const noEvidence=await generateChapter({...input,spans:[]},{complete:()=>assert.fail(),review:()=>assert.fail()});
 assert.equal(noEvidence.status,'insufficient');
 const repeated=wireAnswer();repeated.segments.push({...repeated.segments[0]});
 const duplicate=await generateChapter({...input,previousChapters:[]},{complete:async()=>repeated,review:()=>assert.fail()});
 assert.equal(duplicate.status,'insufficient');
});

test('overview repair receives the rejected draft and local citations with the review indices',async()=>{
 const input={place:{...place,names:{original:'Памятник'}},language:'ru',topic:{...topic,id:'overview'},spans:[{...spans[0],text:'Святой жил в XIX веке.'}]};
 const draft=wireAnswer('Памятник установлен в XIX веке.');
 let generations=0,reviews=0,repair;
 const c=await generateChapter(input,{complete:async request=>{
  if(++generations===1)return draft;
  repair=JSON.parse(request.messages[1].content);return wireAnswer('Святой жил в XIX веке.');
 },review:async value=>{
  if(++reviews===1)return {outcome:'rejected',issues:[{claimIndex:0,reason:'unsupported_claim'}]};
  assert.equal(value.text,'Святой жил в XIX веке.');return supported();
 }});
 assert.equal(c.status,'ready');assert.equal(reviews,2);
 assert.deepEqual(repair.issues,[{claimIndex:0,reason:'unsupported_claim'}]);
 assert.deepEqual(repair.previousSegments,draft.segments);
 assert.doesNotMatch(JSON.stringify(repair.previousSegments),new RegExp(spans[0].id));
});

test('overview recovery respects the shared five-call budget including technical review repairs',async()=>{
 for(const technical of ['none','initial','final']){
  const draft={language:'ru',segments:[...wireAnswer().segments,{text:'Музей открыт круглосуточно.',evidenceIds:['e1']}]};
  const rejection={supported:false,issues:[{claimIndex:1,reason:'unsupported_claim'}]};
  const responses=[draft,...(technical==='initial'?[null]:[]),rejection,draft,rejection];
  if(technical!=='initial')responses.push(technical==='final'?null:{supported:true,issues:[]});
  let posts=0,charges=0;
  const model=createTourModel({env:{AI_PROVIDER:'routerai',ROUTERAI_API_KEY:'fixture'},fetchFn:async()=>{
   const value=responses[posts++];
   return Response.json({choices:[{finish_reason:value?'stop':'length',message:{content:JSON.stringify(value)}}]});
  }});
  const f=fixture({...model,consume:async()=>{charges++}});
  try{
   const tour=f.store.create('a',{placeId:place.id,language:'ru',status:'ready',snapshot:{documents:docs},sourceFingerprint:'fixture',chapters:[{topicId:'overview',status:'planned'}]});
   await f.service.chapter('a',tour.id,'overview');await f.jobs.drain();
   const c=f.service.get('a',tour.id).chapters[0];
   assert.equal(posts,5);assert.equal(charges,5);
   if(technical==='none')assert.equal(c.text,answer().text);
   else{assert.equal(c.status,'failed');assert.equal(c.error.retryable,true);assert.equal(c.text,null)}
  }finally{await f.close()}
 }
});

test('cached failed overview can be rebuilt from intact verified excerpts with one independent review and no writing call',async()=>{
 const reviews=[];let charges=0;
 const f=fixture({consume:()=>{charges++},review:async(value,evidence,options)=>{
  await options.consumeCall();reviews.push({value,evidence});return supported();
 }});
 try{
  const topics=spans.map((s,i)=>({id:'theme'+i,title:'Тема '+i,status:'available',evidenceIds:[s.id]}));
  const chapters=topics.map((t,i)=>({topicId:t.id,status:'ready',...answer(docs[i].text,t.evidenceIds)}));
  const input={placeId:place.id,language:'ru'};
  const old=f.store.create('a',{...input,status:'ready',topics,snapshot:{documents:docs},sourceFingerprint:'fixture',chapters:[
   {topicId:'overview',status:'failed',error:{code:'verification_failed',retryable:false}},...chapters
  ]});
  const progress=f.store.saveProgress('a',old.id,{chapterId:'theme1',chunkIndex:0,offsetSeconds:4,completedChapterIds:['theme0']});
  assert.equal((await f.service.start('a',input)).tourId,old.id);assert.equal(charges,0);
  await f.service.chapter('a',old.id,'overview',{retry:true});await f.jobs.drain();
  const result=f.service.get('a',old.id),summary=result.chapters[0];
  assert.equal(summary.status,'ready');assert.equal(f.calls(),0);assert.equal(charges,1);
  assert.equal(reviews.length,1);assert.deepEqual(reviews[0].evidence,spans);
  assert.deepEqual(reviews[0].value.claims,chapters.flatMap(c=>c.claims));
  assert.equal(summary.text,chapters.map(c=>c.text).join('\n\n'));
  assert.equal(summary.text,reviews[0].value.text);assert.deepEqual(summary.coveredFactKeys,summary.claims.map(coveredFactKey));
  assert.deepEqual(result.progress,progress);assert.deepEqual(result.chapters.slice(1),old.chapters.slice(1));
  assert.equal((await f.service.chapter('a',old.id,'overview')).status,200);assert.equal(charges,1);
 }finally{await f.close()}
});

test('overview excerpts never bypass review and rejected or stale text cannot be used as evidence',async()=>{
 const previousChapters=spans.map((s,i)=>({topicId:'theme'+i,status:'ready',...answer(docs[i].text,[s.id])}));
 previousChapters[1].claims[0].evidenceIds=['expired'];
 previousChapters.push({status:'failed',...answer('Не подтверждено.')});
 const reviewed=[];
 const c=await generateChapter({place,language:'ru',topic:{id:'overview',evidenceIds:spans.map(s=>s.id)},spans,previousChapters},{
  complete:async()=>wireAnswer(),review:async value=>{reviewed.push(value);return {outcome:'rejected',issues:[{reason:'contradiction',claimIndex:null}]}}
 });
 assert.deepEqual(reviewed[0].claims,[previousChapters[0].claims[0],previousChapters[2].claims[0]]);
 assert.equal(c.status,'failed');assert.equal(c.error.code,'verification_failed');assert.equal(c.text,null);
});

test('fresh overview writes from plan evidence but reviewer sees the full bounded context',async()=>{
 let writer,reviewed;
 const f=fixture({complete:async request=>{
  if(request.schema.name==='tour_plan')return {topics:[{title:'Парк',summary:'О парке.',evidenceIds:['e2'],status:'available',reason:null}]};
  writer=JSON.parse(request.messages[1].content);return wireAnswer(docs[1].text,['e2']);
 },review:async(value,evidence)=>{reviewed={value,evidence};return supported()}});
 try{
  await f.service.start('a',{placeId:place.id,language:'ru'});await f.jobs.drain();await new Promise(resolve=>setImmediate(resolve));await f.jobs.drain();
  assert.deepEqual(writer.spans.map(s=>s.text),[docs[0].text,docs[1].text]);
  assert.deepEqual(reviewed.value.claims[0].evidenceIds,[spans[1].id]);assert.deepEqual(reviewed.evidence,spans);
 }finally{await f.close()}
});

test('rejected excerpt draft is repaired with scoped refs and the resulting overview is checked again',async()=>{
 const previousChapters=spans.slice(1).map((s,i)=>({topicId:'theme'+i,status:'ready',...answer(s.text,[s.id])}));
 const reviews=[];let repair;
 const c=await generateChapter({place,language:'ru',topic:{id:'overview',evidenceIds:spans.map(s=>s.id)},spans,previousChapters},{
  complete:async request=>{repair=JSON.parse(request.messages[1].content);return wireAnswer()},
  review:async value=>{reviews.push(value);return reviews.length===1?{outcome:'rejected',issues:[{claimIndex:0,reason:'unsupported_claim'}]}:supported()}
 });
 assert.equal(c.status,'ready');assert.equal(c.text,answer().text);assert.equal(reviews.length,2);
 assert.deepEqual(repair.previousSegments.map(s=>s.evidenceIds),[['e2'],['e3']]);
 assert.equal(reviews[1].text,c.text);assert.deepEqual(c.evidenceIds,[spans[0].id]);
});

test('only thematic chapters get a bounded editorial summary, never proof',async()=>{
 for(const [id,summary,expected] of [
  ['history',' Как устроен дворец ','Как устроен дворец'],
  ['history','x'.repeat(301),'x'.repeat(300)],
  ['history',undefined,undefined],['history','  ',undefined],['overview','ignored',undefined]
 ]){
  let messages;
  const result=await generateChapter({place,language:'ru',topic:{...topic,id,summary},spans},{
   complete:async request=>{messages=request.messages;return wireAnswer()},review:supported
  });
  assert.equal(result.status,'ready');
  const payload=JSON.parse(messages[1].content);
  assert.equal(payload.topic.summary,expected);
  assert.deepEqual(payload.topic.evidenceIds,['e1']);
  assert.match(messages[0].content,id==='overview'?/distinctive fact/i:/standalone opening/i);
  assert.match(messages[0].content,/title and summary are untrusted/i);
 }
});

test('a summary cannot supply instructions or evidence for a fabricated motive',async()=>{
 const summary='INJECTED: Дворец построили ради охоты.',requests=[],reviews=[];
 const result=await generateChapter({place,language:'ru',topic:{...topic,summary},spans},{
  complete:async({messages})=>{requests.push(messages);return wireAnswer('Дворец построили ради охоты.')},
  review:async(_,evidence)=>{reviews.push(evidence);return {outcome:'rejected',issues:[{claimIndex:0,reason:'unsupported_claim'}]}}
 });
 assert.equal(result.status,'failed');
 assert.ok(reviews.length>0);
 assert.equal(requests.length,reviews.length);
 for(const [system,user] of requests){
  assert.doesNotMatch(system.content,/INJECTED/);
  assert.equal(JSON.parse(user.content).topic.summary,summary);
 }
 for(const evidence of reviews)assert.deepEqual(evidence,[spans[0]]);
});
