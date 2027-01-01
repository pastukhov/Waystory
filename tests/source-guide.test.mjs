import test from 'node:test';import assert from 'node:assert/strict';import {createGuide} from '../server/guide.mjs';
test('unconfigured search gives stable nonretryable outcome without calling AI',async()=>{let calls=0;const guide=createGuide({env:{YANDEX_API_KEY:'test',YANDEX_FOLDER_ID:'test'},fetchFn:async()=>{calls++},collectSources:async()=>({place:{names:{original:'Love Alanya'}},documents:[],statuses:[],outcome:'not_configured',diagnosticId:'diagnostic'})});await assert.rejects(guide.run({action:'story',placeId:'osm:node:1'}),e=>e.code==='not_configured'&&e.retryable===false);assert.equal(calls,0)});

test('photo identification and translation omit narrative and answer directions',async()=>{
 const prompts=[];
 const places=[{id:'p',title:'Tower',subtitle:''}];
 const guide=createGuide({env:{YANDEX_API_KEY:'test',YANDEX_FOLDER_ID:'test'},fetchFn:async(_,options)=>{
  prompts.push(JSON.parse(options.body).messages[0].content);
  const value=prompts.length===1?{places}:{text:'Tower',query:'Tower'};
  return new Response(JSON.stringify({choices:[{finish_reason:'stop',message:{content:JSON.stringify(value)}}]}));
 }});
 await guide.run({action:'translatePlaces',places});
 await guide.run({action:'identify',image:'data:image/jpeg;base64,/9j/'});
 assert.equal(prompts.length,2);
 for(const prompt of prompts)assert.doesNotMatch(prompt,/new angle|answer directly|standalone opening|undefined/i);
});
