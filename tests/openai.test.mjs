import test from 'node:test';
import assert from 'node:assert/strict';
import {aiProvider,selectedProvider} from '../server/ai-provider.mjs';
import {createGuide} from '../server/guide.mjs';

const env={AI_PROVIDER:'openai',OPENAI_API_KEY:'direct-test',ROUTERAI_API_KEY:'speech-test'};

test('Direct OpenAI keeps speech independent and never substitutes another key',()=>{
  assert.equal(selectedProvider(env,'speech'),'routerai');
  assert.equal(aiProvider({...env,OPENAI_API_KEY:' '}).enabled,false);
  assert.throws(()=>aiProvider({...env,OPENAI_MODEL:'openai/model'}),/Invalid OPENAI_MODEL/);
  const config=aiProvider(env);
  assert.deepEqual(new Set([...Object.values(config.models),config.reviewModel]),new Set(['gpt-5.4-mini']));
});

test('Direct OpenAI sends structured vision requests to the fixed API host',async()=>{
  let request;
  const guide=createGuide({env,fetchFn:async(url,options)=>{
    request={url,...options,body:JSON.parse(options.body)};
    return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify({text:'Нет достопримечательности',query:''})}}]});
  }});
  const image='data:image/png;base64,iVBORw0KGgo=';
  await guide.run({action:'identify',image,context:''});
  assert.equal(request.url,'https://api.openai.com/v1/chat/completions');
  assert.equal(request.headers.Authorization,'Bearer direct-test');
  assert.equal(request.redirect,'error');
  assert.equal(request.body.response_format.type,'json_schema');
  assert.equal(request.body.max_completion_tokens,900);
  assert.equal(request.body.reasoning_effort,'none');
  assert.equal(request.body.max_tokens,undefined);
  assert.ok(JSON.stringify(request.body.messages).includes(image));
});
