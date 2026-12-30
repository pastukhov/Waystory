import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {validateRequest} from '../scripts/ops-request.mjs';
import {modelMigrationStatus, createBudgetedFetch, runModelMigrationProbe, verifyCandidatePricing} from '../server/model-migration-probe.mjs';
const env={AI_PROVIDER:'routerai',ROUTERAI_API_KEY:'secret-not-for-logs'};
const old='openai/gpt-4.1-mini', gemini='google/gemini-3.5-flash-lite';
const catalog=async url=>Response.json({data:{id:url.split('/models/')[1].replace('/endpoints',''),endpoints:[{variable_pricings:[],pricing:{prompt:0.000032,completion:0.000266},pricing_units:{prompt:'token',completion:'token'}}]}});
test('reports effective retiring roles and override presence without credentials or Yandex folder',()=>{
 const status=modelMigrationStatus({...env,ROUTERAI_STORY_MODEL:gemini});
 assert.equal(status.provider,'routerai');assert.equal(status.roles.story.model,gemini);assert.equal(status.roles.story.override,true);assert.equal(status.roles.review.model,old);assert.equal(status.roles.review.override,false);assert.equal(status.retiring,true);assert.doesNotMatch(JSON.stringify(status),/secret-not-for-logs/);
 assert.deepEqual(modelMigrationStatus({AI_PROVIDER:'yandex',YANDEX_API_KEY:'secret',YANDEX_FOLDER_ID:'private-folder'}),{provider:'yandex',enabled:true,retiring:false});
});
test('canary is excluded from automatic ops requests and uses one fixed manual identifier',()=>{
 assert.throws(()=>validateRequest({id:'model-test-1',operation:'model-migration-test'}));
 const yaml=readFileSync(new URL('../.github/workflows/operations.yml',import.meta.url),'utf8');assert.match(yaml,/model-migration-test/);assert.match(yaml,/request_id="model-migration-20261230"/);assert.match(yaml,/WAYSTORY_EXPECT_REVISION/);
});
test('budget refuses unrelated routes, uncapped tokens, and excessive reservations before network',async()=>{
 let calls=0;const b=createBudgetedFetch({fetchFn:async()=>{calls++;return Response.json({usage:{prompt_tokens:2,completion_tokens:2},choices:[]})},budgetRub:0.01});
 const body={model:gemini,max_tokens:4000,stream:false,messages:[{role:'user',content:'test'}]};const url='https://routerai.ru/api/v1/chat/completions';
 await assert.rejects(b.fetch('https://other.invalid',{method:'POST',body:JSON.stringify(body)}));await assert.rejects(b.fetch(url,{method:'POST',body:JSON.stringify({...body,max_tokens:undefined})}));await assert.rejects(b.fetch(url,{method:'POST',body:JSON.stringify(body)}));assert.equal(calls,0);
});
test('safe active settings skip all paid requests',async()=>{
 const logs=[];const safe={...env,ROUTERAI_STORY_MODEL:gemini,ROUTERAI_QUESTION_MODEL:gemini,ROUTERAI_VISION_MODEL:gemini,ROUTERAI_REVIEW_MODEL:gemini};
 assert.equal(await runModelMigrationProbe({env:safe,fetchFn:()=>assert.fail('paid request'),report:x=>logs.push(x)}),true);assert.ok(logs.some(x=>x.probe==='model-migration-skip'));
});

test('bounded comparison exercises actual guide, review, tour and image adapters',async()=>{
 const calls=[],logs=[];
 const fake=async(url,options)=>{
  assert.equal(url,'https://routerai.ru/api/v1/chat/completions');const b=JSON.parse(options.body),name=b.response_format.json_schema.name;assert.equal('temperature' in b,false);calls.push({model:b.model,name});let data;
  if(name==='waystory_story')data={title:'Речной музей',blocks:[{title:'Открытие',depth:0,text:'Музей открылся в 1984 году.',sourceIds:['model-fixture-0']}]};
  else if(name==='waystory_question')data={text:'Музей открылся в 1984 году.',sourceIds:['model-fixture-0']};
  else if(name==='grounding')data={supported:true,issues:[],items:[{index:0,sourceId:'model-fixture-0',quote:'The Test River Museum opened in 1984.'}]};
  else if(name==='waystory_translatePlaces')data={places:[{id:'fixed-id',title:'Речной музей',subtitle:'Коллекция керамики'}]};
  else if(name==='waystory_identify'){assert.match(b.messages[1].content[1].image_url.url,/^data:image\/png;base64,/);assert.doesNotMatch(b.messages[1].content[0].text,/красн|треуголь/i);data={text:'Красный треугольник, не достопримечательность.',query:''};}
  else if(name==='tour_plan'){assert.ok(options.signal instanceof AbortSignal,'tour plan must have bounded signal');data={topics:[{title:'История',summary:'Дата открытия',evidenceIds:['e1'],status:'available',reason:null}]};}
  else if(name==='tour_chapter')data={language:'ru',segments:[{text:'Музей открылся в 1984 году.',evidenceIds:['e1']}]};
  else if(name==='chapter_grounding'){const negative=b.messages[1].content.includes('1820');data=negative?{supported:false,issues:[{claimIndex:0,reason:'unsupported_claim'}]}:{supported:true,issues:[]};}
  else assert.fail(name);
  return Response.json({usage:{prompt_tokens:800,completion_tokens:100,cost:0.1},choices:[{finish_reason:'stop',message:{content:JSON.stringify(data)}}]});
 };
 assert.equal(await runModelMigrationProbe({env,fetchFn:fake,fetchCatalog:catalog,report:x=>logs.push(x)}),true);
 assert.equal(logs.filter(x=>x.probe==='model-migration-candidate'&&x.passed).length,2);
 for(const model of [gemini,'openai/gpt-5.4-mini'])assert.deepEqual(new Set(calls.filter(c=>c.model===model).map(c=>c.name)),new Set(['waystory_story','waystory_question','grounding','waystory_translatePlaces','waystory_identify','tour_plan','tour_chapter','chapter_grounding']));
 assert.ok(logs.at(-1).estimatedRub<20);assert.doesNotMatch(JSON.stringify(logs),/secret-not-for-logs|The Test River Museum|Красный треугольник/);
 const anomalyLogs=[];assert.equal(await runModelMigrationProbe({env,fetchCatalog:catalog,fetchFn:async(url,options)=>{if(JSON.parse(options.body).model===gemini)return fake(url,options);return Response.json({usage:{prompt_tokens:2,completion_tokens:2,cost:100},choices:[{finish_reason:'stop'}]});},report:x=>anomalyLogs.push(x)}),false);assert.equal(anomalyLogs.at(-1).safetyFailed,true);assert.ok(anomalyLogs.at(-1).estimatedRub>100);
});
test('missing usage prevents any second paid request',async()=>{
 let calls=0;const b=createBudgetedFetch({fetchFn:async()=>{calls++;return Response.json({choices:[{finish_reason:'stop'}]})}}), options={method:'POST',body:JSON.stringify({model:gemini,messages:[],stream:false,max_tokens:10,response_format:{type:'json_schema',json_schema:{name:'grounding'}}})};
 await assert.rejects(b.fetch('https://routerai.ru/api/v1/chat/completions',options));await assert.rejects(b.fetch('https://routerai.ru/api/v1/chat/completions',options));assert.equal(calls,1);assert.equal(b.stats().stopped,true);
});

test('current endpoint prices are required before any paid call; unrecognized or excessive rates fail closed',async()=>{
 assert.equal(await verifyCandidatePricing(gemini,catalog),true);
 assert.equal(await verifyCandidatePricing(gemini,async()=>Response.json({data:{id:gemini,endpoints:[{variable_pricings:[],pricing:{prompt:0.1,completion:0.02},pricing_units:{prompt:'token',completion:'token'}}]}})),false);
 assert.equal(await runModelMigrationProbe({env,fetchFn:()=>assert.fail('paid request'),fetchCatalog:async()=>new Response('',{status:503})}),false);
});

test('provider billing anomaly stops comparison and reports the actual charged cost, not the reserved amount',async()=>{
 const logs=[];let calls=0;const b=createBudgetedFetch({fetchFn:async()=>{calls++;return Response.json({usage:{prompt_tokens:2,completion_tokens:2,cost:5},choices:[{finish_reason:'stop'}]})},report:x=>logs.push(x)}),options={method:'POST',body:JSON.stringify({model:gemini,messages:[],stream:false,max_tokens:10,response_format:{type:'json_schema',json_schema:{name:'grounding'}}})};
 await assert.rejects(b.fetch('https://routerai.ru/api/v1/chat/completions',options));assert.equal(b.stats().estimatedRub,5);assert.equal(logs[0].costRub,5);await assert.rejects(b.fetch('https://routerai.ru/api/v1/chat/completions',options));assert.equal(calls,1);
});
