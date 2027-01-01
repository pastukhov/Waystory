import test from 'node:test';
import assert from 'node:assert/strict';
import {createTourPlayer} from '../dist/tour-player.mjs';
import {speechTextHash,SPEECH_CHUNKING_VERSION} from '../dist/speech.mjs';
const tick=()=>new Promise(r=>setImmediate(r));
const chapter=(id,status='ready')=>({id:'c-'+id,topicId:id,status,text:status==='ready'?'Text for '+id:null});
const fixture=()=>({id:'tour',language:'en',status:'ready',topics:[{id:'history',title:'History'},{id:'park',title:'Park'}],chapters:[chapter('overview'),chapter('history'),chapter('park')]});
function setup(options={}){const calls=[],saved=[],changes=[];const narrator={state:'idle',onComplete:options.onLegacyComplete,play(blocks,cursor){calls.push(['play',blocks,cursor]);this.state='playing'},stop(){this.state='idle'},pause(){this.state='paused'},resume(){this.state='playing'}};const client={prepareChapter:async(id,topic)=>{calls.push(['prepare',topic]);return chapter(topic)},waitFor:async()=>fixture(),...options.client};const p=createTourPlayer({client,narrator,saveProgress:async(id,value)=>saved.push(value),onChange:s=>changes.push(s),...options});return {p,narrator,calls,saved,changes}}
test('a selected chapter completes only on the narrator final-block completion',async()=>{const {p,narrator,saved}=setup();p.open(fixture());await p.play('overview');narrator.onProgress({blockId:'c-overview',chunkIndex:1,offsetSeconds:2});p.pause();await tick();assert.deepEqual(saved.at(-1).completedChapterIds,[]);narrator.onComplete({id:'c-overview'});await tick();assert.deepEqual(saved.at(-1).completedChapterIds,['c-overview']);p.dispose()});
test('continuous false performs no work on other chapters',async()=>{const {p,narrator,calls}=setup();p.open(fixture());await p.play('overview');narrator.onComplete({id:'c-overview'});await tick();assert.equal(calls.length,1);p.dispose()});
test('continuous prepares one next topic then advances after completion',async()=>{const tour=fixture();tour.chapters[1]=chapter('history','planned');tour.chapters[2]=chapter('park','planned');const {p,narrator,calls}=setup();p.open(tour);p.setContinuous(true);await p.play('overview');await tick();assert.deepEqual(calls.filter(c=>c[0]==='prepare').map(c=>c[1]),['history']);narrator.onComplete({id:'c-overview'});await tick();assert.equal(calls.filter(c=>c[0]==='play')[1][1][0].id,'c-history');p.dispose()});
test('manual topic selection aborts stale polling even when transport ignores cancellation',async()=>{let finish,signal;const tour=fixture();tour.chapters[1]=chapter('history','generating');const {p,calls}=setup({client:{waitFor:(id,predicate,o)=>{signal=o.signal;return new Promise(r=>finish=r)}}});p.open(tour);const old=p.play('history');await tick();await p.play('park');assert.equal(signal.aborted,true);finish(fixture());await old;assert.equal(calls.at(-1)[1][0].id,'c-park');p.dispose()});
test('changed text hash and chunking version reset resume seconds',async()=>{for(const textHash of ['old',speechTextHash('Text for overview')]){const {p,calls}=setup();p.open(fixture(),{tourId:'tour',chapterId:'c-overview',chunkIndex:2,offsetSeconds:9,textHash,chunkingVersion:textHash==='old'?1:99});await p.resume();assert.equal(calls.at(-1)[2].offsetSeconds,0);p.dispose()}});
test('matching cursor resumes manually and never starts on open',async()=>{const {p,calls}=setup();p.open(fixture(),{tourId:'tour',chapterId:'c-overview',chunkIndex:0,offsetSeconds:9,textHash:speechTextHash('Text for overview'),chunkingVersion:SPEECH_CHUNKING_VERSION});assert.equal(calls.length,0);await p.resume();assert.equal(calls[0][2].offsetSeconds,9);p.dispose()});
test('prefetch 401 waits for current chapter boundary and never auto resumes',async()=>{let auth=0;const tour=fixture();tour.chapters[1]=chapter('history','planned');const {p,narrator,calls}=setup({client:{prepareChapter:async()=>{throw Object.assign(Error('auth'),{status:401})}},onAuthRequired:()=>auth++});p.open(tour);p.setContinuous(true);await p.play('overview');await tick();assert.equal(auth,0);assert.equal(narrator.state,'playing');narrator.onComplete({id:'c-overview'});await tick();assert.equal(auth,1);assert.equal(calls.length,1);p.dispose()});
test('failed chapter needs explicit retry and does not clear readable ready chapters',async()=>{let retried=0;const tour=fixture();tour.chapters[1]={...chapter('history','failed'),error:{retryable:true}};const {p,calls}=setup({client:{retryChapter:async()=>{retried++;return chapter('history')}}});p.open(tour);await p.play('history');assert.equal(calls.length,0);await p.play('history',{retry:true});assert.equal(retried,1);assert.equal(calls.at(-1)[1][0].id,'c-history');p.dispose()});
test('invalid local cursors cannot reach narration or progress persistence',async()=>{for(const patch of [{chunkIndex:999},{chunkIndex:-1},{chunkIndex:1.5},{offsetSeconds:Infinity},{offsetSeconds:-3},{chapterId:'foreign'},{textHash:12}]){const {p,calls}=setup();p.open(fixture(),{tourId:'tour',chapterId:'c-overview',chunkIndex:0,offsetSeconds:2,textHash:speechTextHash('Text for overview'),chunkingVersion:SPEECH_CHUNKING_VERSION,...patch});await p.resume();assert.equal(calls.at(-1)[2].offsetSeconds,0);p.dispose()}});
test('server-authorized progress restores immutable chapter cursor without local backup',async()=>{const tour=fixture();tour.progress={chapterId:'c-history',chunkIndex:0,offsetSeconds:8,completedChapterIds:['c-overview'],chunkingVersion:SPEECH_CHUNKING_VERSION};const {p,calls}=setup();p.open(tour);assert.equal(calls.length,0);await p.resume();assert.equal(calls[0][1][0].id,'c-history');assert.equal(calls[0][2].offsetSeconds,8);p.dispose()});
test('progress writes stay ordered so a delayed cursor cannot undo completion',async()=>{let finish;const delivered=[];const {p,narrator}=setup({saveProgress:(id,value)=>new Promise(resolve=>{if(!finish)finish=()=>{delivered.push(value);resolve()};else{delivered.push(value);resolve()}})});p.open(fixture());await p.play('overview');narrator.onProgress({blockId:'c-overview',chunkIndex:0,offsetSeconds:3});p.pause();narrator.onComplete({id:'c-overview'});await tick();assert.deepEqual(delivered,[]);finish();await tick();assert.deepEqual(delivered.at(-1).completedChapterIds,['c-overview']);p.dispose()});
test('another tour local backup does not hide this tour server progress',async()=>{const tour=fixture();tour.progress={chapterId:'c-history',chunkIndex:0,offsetSeconds:8,completedChapterIds:[],chunkingVersion:SPEECH_CHUNKING_VERSION};const {p,calls}=setup();p.open(tour,{tourId:'another',chapterId:'foreign',chunkIndex:0,offsetSeconds:9,textHash:'0000000000000000',chunkingVersion:SPEECH_CHUNKING_VERSION});await p.resume();assert.equal(calls.at(-1)[1][0].id,'c-history');assert.equal(calls.at(-1)[2].offsetSeconds,8);p.dispose()});
test('changed text resets the same selected topic rather than returning to overview',async()=>{const {p,calls}=setup();p.open(fixture(),{tourId:'tour',chapterId:'c-history',chunkIndex:8,offsetSeconds:9,textHash:'0000000000000000',chunkingVersion:SPEECH_CHUNKING_VERSION});await p.resume();assert.equal(calls.at(-1)[1][0].id,'c-history');assert.equal(calls.at(-1)[2].offsetSeconds,0);p.dispose()});
test('tour chapter completion notifies history without legacy heard-block callbacks',async()=>{const completed=[],legacy=[];const {p,narrator}=setup({onLegacyComplete:value=>legacy.push(value),onChapterComplete:value=>completed.push(value)});p.open(fixture());await p.play('overview');narrator.onProgress({blockId:'c-overview',chunkIndex:0,offsetSeconds:2});assert.equal(completed.length,0);narrator.onComplete({id:'c-overview'});assert.equal(completed.length,1);assert.equal(completed[0].chapterId,'c-overview');assert.equal(completed[0].tourId,'tour');assert.deepEqual(legacy,[]);p.dispose()});
test('clear releases the previous tour and cannot resume it under a new place',async()=>{const {p,calls}=setup();p.open(fixture());await p.play('overview');p.clear();assert.equal(p.getState().tour,null);await p.resume();assert.equal(calls.length,1);p.dispose()});

test('playback telemetry records first audio once and first fragment gap without paused time',async()=>{
 let time=100;const events=[];
 const narrator={state:'idle',play(){this.onState('loading')},stop(){},pause(){this.onState('paused')}};
 const tour={id:'tour',language:'ru',topics:[],chapters:[{id:'overview',topicId:'overview',status:'ready',text:'Музей открыт.'}]};
 const player=createTourPlayer({client:{playbackEvent:async(id,body)=>events.push({id,...body})},narrator,saveProgress:async()=>{},now:()=>time});player.open(tour);await player.play('overview');time=250;narrator.onState('playing');narrator.onState('playing');time=300;narrator.onState('loading');time=400;narrator.onState('playing');narrator.onState('paused');time=800;narrator.onState('playing');
 assert.deepEqual(events.map(({type,durationMs})=>({type,durationMs})),[{type:'first_audio',durationMs:150},{type:'gap',durationMs:100}]);assert.equal(events[0].attemptId,events[1].attemptId);player.dispose();
});

test('fragment gap includes delayed TTS through repeated loading states and manual resume creates no gap',async()=>{
 let time=0;const events=[],narrator={state:'idle',play(){this.onState('loading')},stop(){},pause(){this.onState('paused')},resume(){this.onState('loading')}};
 const player=createTourPlayer({client:{playbackEvent:async(id,body)=>events.push(body)},narrator,saveProgress:async()=>{},now:()=>time});const tour={id:'tour',language:'ru',topics:[],chapters:[{id:'overview',topicId:'overview',status:'ready',text:'Музей.'}]};
 player.open(tour);await player.play('overview');time=50;narrator.onState('playing');time=100;narrator.onState('loading');time=500;narrator.onState('loading');time=550;narrator.onState('playing');assert.equal(events.find(e=>e.type==='gap').durationMs,450);
 events.length=0;await player.play('overview');time=600;narrator.onState('playing');time=700;narrator.onState('paused');time=1000;narrator.onState('loading');time=1100;narrator.onState('playing');assert.equal(events.filter(e=>e.type==='gap').length,0);player.dispose();
});

test('pause before first audio excludes human wait and cancels continuous boundary gap',async()=>{
 let time=0;const events=[],narrator={state:'idle',play(){this.onState('loading')},stop(){}};
 const player=createTourPlayer({client:{playbackEvent:async(id,body)=>events.push(body)},narrator,saveProgress:async()=>{},now:()=>time});const tour={id:'tour',language:'ru',topics:[{id:'t'}],chapters:[{id:'overview',topicId:'overview',status:'ready',text:'Обзор.'},{id:'t',topicId:'t',status:'ready',text:'Музей.'}]};
 player.open(tour);await player.play('overview');player.setContinuous(true);time=50;narrator.onState('playing');time=100;narrator.onComplete({id:'overview'});await new Promise(r=>setImmediate(r));time=200;narrator.onState('paused');time=1000;narrator.onState('loading');time=1050;narrator.onState('playing');
 assert.equal(events.filter(e=>e.chapterId==='t'&&e.type==='gap').length,0);assert.equal(events.find(e=>e.chapterId==='t'&&e.type==='first_audio').durationMs,150);player.dispose();
});

test('primary action starts continuous tour, pauses/resumes, advances completed chapter and explicitly restarts at the end',async()=>{
 const {p,narrator,calls}=setup();p.open(fixture());await p.primary();assert.equal(p.getState().continuous,true);assert.equal(calls.at(-1)[1][0].id,'c-overview');
 await p.primary();assert.equal(narrator.state,'paused');await p.primary();assert.equal(narrator.state,'playing');
 p.setContinuous(false);narrator.onComplete({id:'c-overview'});await p.primary();assert.equal(calls.at(-1)[1][0].id,'c-history');
 p.setContinuous(false);narrator.onComplete({id:'c-history'});await p.primary();assert.equal(calls.at(-1)[1][0].id,'c-park');
 p.setContinuous(false);narrator.onComplete({id:'c-park'});assert.equal(p.getState().action,'restart');await p.primary();assert.equal(calls.at(-1)[1][0].id,'c-overview');assert.deepEqual(p.getState().completedChapterIds,[]);p.dispose();
});
test('primary resumes saved cursor, keeps manual selection noncontinuous, and retries failed chapter explicitly',async()=>{
 const {p,narrator,calls}=setup();p.open(fixture(),{tourId:'tour',chapterId:'c-history',chunkIndex:0,offsetSeconds:9,textHash:speechTextHash('Text for history'),chunkingVersion:SPEECH_CHUNKING_VERSION});await p.primary();assert.equal(calls.at(-1)[2].offsetSeconds,9);assert.equal(p.getState().continuous,false);p.pause();await p.primary();assert.equal(narrator.state,'playing');p.dispose();
 const tour=fixture();tour.chapters[0]={...chapter('overview','failed'),error:{retryable:true}};const retried=setup({client:{retryChapter:async()=>chapter('overview')}});retried.p.open(tour);assert.equal(retried.p.getState().action,'retry');await retried.p.primary();assert.equal(retried.calls.at(-1)[1][0].id,'c-overview');retried.p.dispose();
});
test('pending chapter preparation disables primary without preparing a different topic',async()=>{
 let resolve;const tour=fixture();tour.chapters[1]=chapter('history','planned');const {p,calls}=setup({client:{prepareChapter:()=>new Promise(r=>resolve=r)}});p.open(tour);const pending=p.play('history');assert.equal(p.getState().action,'preparing');await p.primary();assert.equal(calls.length,0);resolve(chapter('history'));await pending;assert.equal(calls.at(-1)[1][0].id,'c-history');p.dispose();
});
test('completed tour with unavailable overview restarts the first ready chapter',async()=>{
 const tour=fixture();tour.chapters[0]=chapter('overview','insufficient');tour.progress={chapterId:'c-park',chunkIndex:0,offsetSeconds:0,completedChapterIds:['c-history','c-park']};const {p,calls}=setup();p.open(tour);assert.equal(p.getState().action,'restart');await p.primary();assert.equal(calls.at(-1)[1][0].id,'c-history');p.dispose();
});
test('stopping pending preparation allows continuing that chapter instead of leaving the control disabled',async()=>{
 const pending=[];const tour=fixture();tour.chapters[1]=chapter('history','planned');const {p,calls}=setup({client:{prepareChapter:()=>new Promise(r=>pending.push(r))}});p.open(tour);const first=p.play('history');p.stop();assert.equal(p.getState().action,'continue');const resumed=p.primary();pending[1](chapter('history'));await resumed;pending[0](chapter('history'));await first;assert.equal(calls.at(-1)[1][0].id,'c-history');p.dispose();
});
test('pause and resume preserve a manually replayed completed chapter',async()=>{
 const {p,narrator,calls}=setup();p.open(fixture());await p.play('overview');narrator.onComplete({id:'c-overview'});await p.play('overview');await p.primary();assert.equal(narrator.state,'paused');const count=calls.length;await p.primary();assert.equal(narrator.state,'playing');assert.equal(p.getState().selected.id,'c-overview');assert.equal(calls.length,count);p.dispose();
});
test('stopping and reloading a completed chapter replay restores its live cursor',async()=>{
 const {p,narrator,saved,calls}=setup();p.open(fixture());await p.play('overview');narrator.onComplete({id:'c-overview'});await p.play('overview');narrator.onProgress({blockId:'c-overview',chunkIndex:0,offsetSeconds:12});p.stop();assert.equal(p.getState().action,'resume');await p.primary();assert.equal(calls.at(-1)[2].offsetSeconds,12);p.stop();await tick();const restored=setup();restored.p.open({...fixture(),progress:saved.at(-1)});await restored.p.primary();assert.equal(restored.calls.at(-1)[1][0].id,'c-overview');assert.equal(restored.calls.at(-1)[2].offsetSeconds,12);restored.p.dispose();p.dispose();
});
test('primary retries eligible next chapter after a terminal failed selection',async()=>{
 const tour=fixture();tour.chapters[1]={...chapter('history','failed'),error:{retryable:false}};tour.chapters[2]={...chapter('park','failed'),error:{retryable:true}};const retried=[];const {p}=setup({client:{retryChapter:async(id,topic)=>{retried.push(topic);return chapter(topic)}}});p.open(tour);await p.play('history');assert.equal(p.getState().action,'retry');await p.primary();assert.equal(retried[0],'park');p.dispose();
});
test('old server progress resets within the chapter but retains completed chapters',async()=>{for(const version of [undefined,1,99]){const tour=fixture();tour.progress={chapterId:'c-history',chunkIndex:0,offsetSeconds:8,completedChapterIds:['c-overview'],...(version===undefined?{}:{chunkingVersion:version})};const {p,calls,saved}=setup();p.open(tour);await p.resume();assert.equal(calls.at(-1)[1][0].id,'c-history');assert.equal(calls.at(-1)[2].offsetSeconds,0);assert.deepEqual(p.getState().completedChapterIds,['c-overview']);p.pause();await tick();assert.equal(saved.at(-1).chunkingVersion,2);p.dispose()}});

test('continuous playback skips rejected narration without crediting it as heard',async()=>{
 const tour=fixture();tour.chapters[0]=chapter('overview','generating');tour.chapters[1]=chapter('history','planned');
 const updated=structuredClone(tour);
 updated.chapters[0]={...chapter('overview','failed'),error:{code:'verification_failed',retryable:true}};
 const {p,calls}=setup({client:{waitFor:async()=>updated,prepareChapter:async(_,topic)=>chapter(topic)}});
 p.open(tour);await p.primary();
 assert.deepEqual(calls.map(c=>c[1][0].id),['c-history']);
 assert.deepEqual(p.getState().completedChapterIds,[]);p.dispose();
});
test('manual selection waits for a busy overview and then starts the chosen topic',async()=>{
 const tour=fixture();tour.chapters[0]=chapter('overview','generating');tour.chapters[1]=chapter('history','planned');
 let count=0;
 const {p,calls}=setup({client:{
  prepareChapter:async(_,topic)=>{if(++count===1)throw Object.assign(new Error('busy'),{status:429,code:'busy'});return chapter(topic)},
  waitFor:async(_,done)=>{assert.equal(done(tour),false);const updated=structuredClone(tour);updated.chapters[0]=chapter('overview','failed');assert.equal(done(updated),true);return updated}
 }});
 p.open(tour);await p.play('history');assert.equal(count,2);assert.equal(calls[0][1][0].id,'c-history');p.dispose();
});
test('manual rejection and continuous quota or retryable failures never trigger another chapter',async()=>{
 for(const [manual,code,retryable] of [[true,'verification_failed',false],[false,'budget_exhausted',false],[false,'provider_error',true]]){
  const tour=fixture();tour.chapters[0]=chapter('overview','planned');
  const {p,calls}=setup({client:{prepareChapter:async()=>({...chapter('overview','failed'),error:{code,retryable}})}});
  p.open(tour);if(manual)await p.play('overview');else await p.primary();
  assert.deepEqual(calls,[]);assert.equal(p.getState().selected.topicId,'overview');p.dispose();
 }
});
test('stopping while waiting for the job slot prevents another request',async()=>{
 const tour=fixture();tour.chapters[0]=chapter('overview','generating');tour.chapters[1]=chapter('history','planned');
 let finish,count=0;
 const {p,calls}=setup({client:{
  prepareChapter:async()=>{count++;throw Object.assign(new Error('busy'),{status:429,code:'busy'})},
  waitFor:()=>new Promise(resolve=>{finish=resolve})
 }});
 p.open(tour);const pending=p.play('history');await tick();p.stop();finish(tour);await pending;
 assert.equal(count,1);assert.deepEqual(calls,[]);p.dispose();
});

test('the opening evidence guides both list order and continuous playback, leaving technical topics on demand',async()=>{
 const {p,narrator,calls}=setup(),tour=fixture();
 tour.topics[0].angle='history';tour.topics[0].evidenceIds=['later'];
 tour.topics[1].angle='detail';tour.topics[1].evidenceIds=['opening'];
 tour.topics.unshift({id:'math',angle:'technical',title:'Calculations',evidenceIds:['opening']});
 tour.chapters.push(chapter('math','planned'));
 tour.chapters[0].claims=[{evidenceIds:['opening']},{evidenceIds:['later']}];
 p.open(tour);
 assert.deepEqual(p.getState().tour.topics.map(t=>t.id),['park','history','math']);
 await p.primary();
 for(const id of ['overview','park','history']){
  assert.equal(p.getState().selected.topicId,id);
  narrator.onComplete({id:'c-'+id});await tick();
 }
 assert.equal(calls.some(c=>c[0]==='prepare'),false);
 assert.equal(p.getState().action,'restart');
 await p.play('math');assert.equal(p.getState().selected.topicId,'math');
 p.dispose();
});
test('overview generated on demand selects the related chapter before prefetch',async()=>{
 const tour=fixture();
 tour.topics.forEach(t=>{t.angle='detail';t.evidenceIds=[t.id]});
 tour.chapters=tour.chapters.map(c=>chapter(c.topicId,'planned'));
 const requests=[];
 const {p}=setup({client:{prepareChapter:async(_,topic)=>{
  requests.push(topic);return {...chapter(topic),claims:[{evidenceIds:['park']}]}
 }}});
 p.open(tour);await p.primary();await tick();
 assert.deepEqual(requests,['overview','park']);
 p.dispose();
});
test('a permanently failed technical topic never invites an impossible selection',()=>{
 const {p}=setup(),tour=fixture();
 tour.topics=[{id:'math',angle:'technical'}];
 const math=chapter('math','failed');
 tour.chapters=[chapter('overview','insufficient'),math];
 p.open(tour);assert.equal(p.getState().action,'unavailable');
 math.error={retryable:true};p.open(tour);assert.equal(p.getState().action,'choose');
 p.dispose();
});
