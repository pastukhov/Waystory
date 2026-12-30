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

import {EventEmitter} from 'node:events';
import {createSpeech} from '../server/tts.mjs';

test('Realtime narration uses only the OpenAI key and caches completed WAV audio',async()=>{
  let calls=0;
  class Socket extends EventEmitter {
    constructor(url,options){
      super();
      assert.equal(url,'wss://api.openai.com/v1/realtime?model=gpt-realtime-2.1-mini');
      assert.equal(options.headers.Authorization,'Bearer direct-test');
      queueMicrotask(()=>this.emit('open'));
    }
    send(data){
      calls++;
      assert.equal(JSON.parse(data).response.input[0].content[0].text,'Hello');
      this.emit('message',JSON.stringify({type:'response.output_audio.delta',delta:'AQIDBA=='}));
      this.emit('message',JSON.stringify({type:'response.done',response:{status:'completed'}}));
    }
    terminate(){}
  }
  const speech=createSpeech({env:{...env,TTS_PROVIDER:'openai'},Socket});
  for(let n=0;n<2;n++){
    const audio=await speech.run({text:'Hello',language:'en'});
    assert.equal(audio.toString('ascii',0,4),'RIFF');
    assert.equal(audio.readUInt32LE(24),24000);
    assert.deepEqual([...audio.subarray(44)],[1,2,3,4]);
  }
  assert.equal(calls,1);
});

test('Interrupted Realtime streams are closed and never cached',async()=>{
  let closed=0;
  class Socket extends EventEmitter {
    constructor(){super();queueMicrotask(()=>this.emit('close'))}
    terminate(){closed++}
  }
  const speech=createSpeech({env:{...env,TTS_PROVIDER:'openai'},Socket});
  for(let n=0;n<2;n++)await assert.rejects(speech.run({text:'Hello'}),{status:502});
  assert.equal(closed,2);
});
