// Executed via stdin inside the existing container. Never prints environment values.
const mode=process.argv[2]||'diagnose',env=process.env;
const secrets=Object.entries(env).filter(([k,v])=>/KEY|SECRET|TOKEN|PASSWORD|COOKIE|FOLDER|EMAIL|CLIENT_ID/.test(k)&&v?.length>3).map(([,v])=>v).sort((a,b)=>b.length-a.length);
const clean=value=>secrets.reduce((s,v)=>s.replaceAll(v,'[redacted]'),String(value)).slice(0,1200);
const report=data=>console.log(JSON.stringify(data));
function webVerified(result){return result.status==='ok'&&Array.isArray(result.documents)&&result.documents.length>0}
async function errorBody(response){
 const reader=response.body?.getReader();if(!reader)return '';
 let text='',bytes=0;try{while(bytes<8192){const {done,value}=await reader.read();if(done)break;bytes+=value.length;text+=Buffer.from(value).toString('utf8')}}finally{await reader.cancel().catch(()=>{})}
 return clean(text);
}
async function probe(name,url,options){
 const start=Date.now();try{const r=await fetch(url,{...options,redirect:'error',signal:AbortSignal.timeout(20000)});const result={probe:name,status:r.status,durationMs:Date.now()-start};
 if(!r.ok){result.error=await errorBody(r);process.exitCode=1}else await r.body?.cancel();report(result);
 }catch(e){report({probe:name,error:e.name==='TimeoutError'?'timeout':'network_error',durationMs:Date.now()-start});process.exitCode=1}
}
if(mode==='diagnose'){
 const base='http://127.0.0.1:5173';
 const {aiProvider,selectedProvider}=await import(new URL('./server/ai-provider.mjs','file://'+process.cwd()+'/'));
 const ai=aiProvider(env);report({probe:'ai-settings',provider:ai.provider,enabled:ai.enabled,speechProvider:selectedProvider(env,'speech'),routerKeyConfigured:!!env.ROUTERAI_API_KEY});
 const {modelMigrationStatus}=await import(new URL('./server/model-migration-probe.mjs','file://'+process.cwd()+'/'));
 report({probe:'model-migration-settings',...modelMigrationStatus(env)});
 report({probe:'backup-search-settings',braveKeyConfigured:!!env.BRAVE_SEARCH_API_KEY});
 report({probe:'global-source-settings',enabled:env.GLOBAL_SOURCE_DISCOVERY_ENABLED==='true',keyConfigured:!!env.TAVILY_API_KEY,positiveBudget:Number(env.WEB_SEARCH_MAX_CALLS_PER_DAY||0)>0,policyConfigured:!!env.GLOBAL_WEB_USE_POLICY_JSON});
 report({probe:'source-settings',multisource:env.MULTISOURCE_ENABLED!=='false',webRequested:env.WEB_ENRICHMENT_ENABLED==='true',webKeyConfigured:!!env.TAVILY_API_KEY});
 try{const {statfsSync,statSync}=await import('node:fs');const file=env.SOURCE_DB_PATH||'data/sources.sqlite',disk=statfsSync(file);report({probe:'source-disk',databaseBytes:statSync(file).size,freeBytes:disk.bavail*disk.bsize,totalBytes:disk.blocks*disk.bsize})}catch{report({probe:'source-disk',status:'unavailable'})}
 try{const {DatabaseSync}=await import('node:sqlite');const db=new DatabaseSync(env.SOURCE_DB_PATH||'data/sources.sqlite',{readOnly:true});try{const cache=db.prepare('SELECT COUNT(*) AS entries,COALESCE(SUM(doc_count),0) AS documents,COALESCE(SUM(bytes),0) AS bytes FROM source_documents').get();const used=db.prepare('SELECT COALESCE(SUM(calls),0) AS calls FROM provider_budget WHERE day=?').get(new Date().toISOString().slice(0,10))?.calls||0;report({probe:'source-catalog',places:db.prepare('SELECT COUNT(*) AS n FROM places').get().n,cache,webBudgetRemaining:Math.max(0,Number(env.WEB_SEARCH_MAX_CALLS_PER_DAY||0)-used)})}finally{db.close()}}catch{report({probe:'source-catalog',status:'not_initialized'})}
 try{
  const r=await fetch(base+'/api/session',{signal:AbortSignal.timeout(5000)}),s=await r.json();report({probe:'session',status:r.status,googleConfigured:s.enabled===true,anonymous:s.user===null});if(!r.ok||s.user!==null)process.exitCode=1;
  for(const path of ['/api/guide','/api/speech']){const r=await fetch(base+path,{method:'POST',headers:{'Content-Type':'application/json'},body:'{}',signal:AbortSignal.timeout(5000)});report({probe:path,status:r.status,anonymousDenied:r.status===(s.enabled?401:503)});if(r.status!==(s.enabled?401:503))process.exitCode=1;await r.body?.cancel()}
 }catch{report({probe:'application',error:'unreachable'});process.exitCode=1}
}else if(mode==='model-migration-test'){
 const {runModelMigrationProbe}=await import(new URL('./server/model-migration-probe.mjs','file://'+process.cwd()+'/'));
 if(!await runModelMigrationProbe({env,report}))process.exitCode=1;
}else if(mode==='kuskovo-tour-test'||mode==='tour-fixtures-test'){
 const path=mode==='kuskovo-tour-test'?'./server/tours/operations-probe.mjs':'./server/tours/fixtures.mjs';
 const module=await import(new URL(path,'file://'+process.cwd()+'/'));
 if(!await (module.runKuskovoTourProbe||module.runTourFixtures)({env,report}))process.exitCode=1;
}else if(mode==='sources-test'){
 const module=path=>import(new URL(path,'file://'+process.cwd()+'/'));
 const {runSourcesProbe}=await module('./server/sources/probe.mjs');
 const {createPlaceStore}=await module('./server/places/store.mjs');
 const {createPlaces}=await module('./server/places/service.mjs');
 const {createSourceHttp}=await module('./server/sources/http.mjs');
 const {createWikipediaProvider}=await module('./server/sources/wikipedia.mjs');
 const {createOsmProvider}=await module('./server/sources/osm.mjs');
 const {createWikidataProvider}=await module('./server/sources/wikidata.mjs');
 const {createWikivoyageProvider}=await module('./server/sources/wikivoyage.mjs');
 const endpoint=env.OSM_OVERPASS_ENDPOINT||'https://overpass-api.de/api/interpreter';
 const store=createPlaceStore({dbPath:env.SOURCE_DB_PATH||'data/sources.sqlite'});
 try{
  const request=createSourceHttp({osmEndpoint:endpoint}),wikidata=createWikidataProvider({request});
  const places=createPlaces({store,providers:[createWikipediaProvider({request}),createOsmProvider({request,endpoint}),wikidata,createWikivoyageProvider({request,wikidata})]});
  if(!await runSourcesProbe({collect:(place,options)=>places.collect(store.getById(place.id)||place,options),report}))process.exitCode=1;
 }finally{store.close()}
 }else if(mode==='global-source-test'){
 const module=path=>import(new URL(path,'file://'+process.cwd()+'/'));
 const {createPlaceStore}=await module('./server/places/store.mjs');
 const {createSearchProvider}=await module('./server/sources/search-provider.mjs');
 const {configureSearchPolicy}=await module('./server/sources/search-policy.mjs');
 const {buildPlaceContext}=await module('./server/sources/place-context.mjs');
 const {matchCandidate}=await module('./server/sources/match.mjs');
 const store=createPlaceStore({dbPath:env.SOURCE_DB_PATH||'data/sources.sqlite'});
 try{
  const search=createSearchProvider({db:store.db,env});
  const configured=env.GLOBAL_SOURCE_DISCOVERY_ENABLED==='true'&&search.enabled&&configureSearchPolicy(JSON.parse(env.GLOBAL_WEB_USE_POLICY_JSON||'{}'));
  const place=store.search('Love Alanya').find(p=>Object.values(p.names).some(n=>n==='Love Alanya')||p.names.native?.text==='Love Alanya');
  if(!configured||!place){report({probe:'global-source-test',configured,placeFound:!!place});process.exitCode=1}
  else{
   const context=buildPlaceContext(place);
   const result=await search.searchCandidates(context);
   const matches=result.candidates.map(c=>matchCandidate(context,c));
   const reasons={};for(const m of matches)if(m.reason)reasons[m.reason]=(reasons[m.reason]||0)+1;
   const verified=matches.filter(m=>m.decision==='verified').length;
   report({probe:'global-source-test',configured,calls:result.calls,candidates:result.candidates.length,verified,reasons,outcomes:result.outcomes});
   if(!result.outcomes.some(o=>o.status==='ok')||result.outcomes.some(o=>o.status==='partial'))process.exitCode=1;
  }
 }finally{store.close()}
}else if(mode==='official-source-test'){
 const module=path=>import(new URL(path,'file://'+process.cwd()+'/'));
 const {createSourceHttp}=await module('./server/sources/http.mjs');
 const {addOfficialIdentity}=await module('./server/sources/official-identity.mjs');
 const {createOfficialDiscovery}=await module('./server/sources/official-discovery.mjs');
 const start=Date.now(),signal=AbortSignal.timeout(15000);
 const bundle=await addOfficialIdentity({place:{refs:[{provider:'wikipedia',language:'ru',pageId:1236370}]},documents:[{id:'wikipedia:ru:1236370',provider:'wikipedia',title:'Хлебозавод имени Зотова',url:'https://ru.wikipedia.org/?curid=1236370'}]},{request:createSourceHttp(),signal});
 const result=await createOfficialDiscovery()(bundle,{signal,language:'ru'});
 report({probe:'official-source-test',officialSiteFound:!!bundle.documents[0].website,links:result.links.map(({url,kind})=>({url,kind})),statuses:result.statuses,durationMs:Date.now()-start});
 if(!result.links.some(l=>l.kind==='audio'))process.exitCode=1;
}else if(mode==='web-source-test'){
 const {createPlaceStore}=await import(new URL('./server/places/store.mjs','file://'+process.cwd()+'/'));
 const {createWebEnrichment}=await import(new URL('./server/sources/tavily.mjs','file://'+process.cwd()+'/'));
 const store=createPlaceStore({dbPath:env.SOURCE_DB_PATH||'data/sources.sqlite'});
 try{const web=createWebEnrichment({env,db:store.db});if(!web.enabled){report({probe:'web-source-test',status:'disabled',...web.stats()});process.exitCode=1}else{const place=store.search('Kızıl Kule').find(p=>(p.names.native?.text||p.names.original)==='Kızıl Kule');if(!place){report({probe:'web-source-test',status:'no-verified-place',...web.stats()});process.exitCode=1}else{const {createSourceHttp}=await import(new URL('./server/sources/http.mjs','file://'+process.cwd()+'/'));const {createOsmProvider}=await import(new URL('./server/sources/osm.mjs','file://'+process.cwd()+'/'));const osm=createOsmProvider({request:createSourceHttp()});const identity=await osm.documents(place);const result=await web.run(place,{language:'ru',identityUrls:identity.documents.map(d=>d.website).filter(Boolean)});report({probe:'web-source-test',status:result.status,documents:result.documents.length,...web.stats()});if(!webVerified(result))process.exitCode=1}}}finally{store.close()}
}else if(mode==='speech-test'){
 const {createSpeech}=await import(new URL('./server/tts.mjs','file://'+process.cwd()+'/'));
 for(const [language,text] of [['ru','Проверка голоса.'],['en','Voice test.']]){
  const start=Date.now(),name='speech-'+language;
  const speech=createSpeech({env,fetchFn:async(...args)=>{
   const response=await fetch(...args);
   if(!response.ok)report({probe:name+'-upstream',status:response.status,error:await errorBody(response.clone())});
   return response;
  }});
  try{const audio=await speech.run({language,text});report({probe:name,valid:true,bytes:audio.length,durationMs:Date.now()-start})}
  catch(error){report({probe:name,valid:false,status:error.status||null,error:clean(error.message),durationMs:Date.now()-start});process.exitCode=1}
 }
}else if(mode==='speech-format-test'){
 const key=env.YANDEX_TTS_API_KEY||env.YANDEX_API_KEY;
 if(!key){report({probe:'speech',error:'not_configured'});process.exitCode=1}else{
  for(const [format,voice] of [['oggopus','filipp'],['mp3','marina']])await probe('speech-ru-'+format+'-'+voice,'https://tts.api.cloud.yandex.net/speech/v1/tts:synthesize',{method:'POST',headers:{Authorization:'Api-Key '+key,'Content-Type':'application/x-www-form-urlencoded','x-data-logging-enabled':'false'},body:new URLSearchParams({text:'Проверка голоса.',voice,lang:'ru-RU',format,speed:'1.0'}).toString()});
 }
}else if(mode==='story-depth-test'||mode==='belorussky-story-test'){
 const module=path=>import(new URL(path,'file://'+process.cwd()+'/'));
 const {createPlaceStore}=await module('./server/places/store.mjs');const {createPlaces}=await module('./server/places/service.mjs');
 const {createSourceHttp}=await module('./server/sources/http.mjs');const {createWikipediaProvider}=await module('./server/sources/wikipedia.mjs');const {createWikidataProvider}=await module('./server/sources/wikidata.mjs');const {createWikivoyageProvider}=await module('./server/sources/wikivoyage.mjs');const {createGuide}=await module('./server/guide.mjs');
 const store=createPlaceStore({dbPath:env.SOURCE_DB_PATH||'data/sources.sqlite'}),request=createSourceHttp(),wiki=createWikipediaProvider({request}),wikidata=createWikidataProvider({request});
 try{
  const places=createPlaces({store,providers:[wiki,wikidata,createWikivoyageProvider({request,wikidata})]});
  const resolved=await places.resolve(mode==='belorussky-story-test'?{provider:'wikipedia',language:'en',pageId:8392086}:{provider:'wikipedia',language:'ru',pageId:3682050},{language:'ru'});const place=store.getById(resolved.place.id);
  const bundle=await places.collect(place,{language:'ru'});const start=Date.now();
  const {toLegacyPlace}=await module('./dist/places-client.mjs');const fallback=toLegacyPlace(place,bundle.documents,'ru');
  report({probe:mode+'-sources',fallbackLanguage:fallback.lang,fallbackPageId:fallback.pageid,sourceLanguages:bundle.documents.filter(d=>d.text?.trim()).map(d=>d.language)});
  if(mode==='belorussky-story-test'&&(fallback.lang!=='ru'||fallback.pageid!==231936))throw Error('Russian station fallback unavailable');
  const {createObservability}=await module('./server/observability.mjs');
  const observer=createObservability({env,write:line=>{const event=JSON.parse(line);if(event.event==='waystory_review_detail')report(event)}});
  const guide=createGuide({env,collectSources:async()=>bundle});const story=await observer.run(()=>guide.run({action:'story',language:'ru',placeId:place.id}));
  const words=story.blocks.map(b=>b.text.trim().split(/\s+/u).length),depths=story.blocks.map(b=>b.depth);
  report({probe:mode,language:story.language,placeId:place.id,blocks:story.blocks.length,depths,words:words.reduce((a,b)=>a+b,0),detailLimited:story.detailLimited,durationMs:Date.now()-start});
  if(!depths.includes(1)||story.language!=='ru'||!/[А-Яа-я]/.test(story.blocks.map(b=>b.text).join(' ')))process.exitCode=1;
 }catch(error){report({probe:mode,status:error.status||null,error:clean(error.message)});process.exitCode=1}finally{store.close()}
}else if(mode==='ai-test'){
 const {aiProvider,generationOptions}=await import(new URL('./server/ai-provider.mjs','file://'+process.cwd()+'/'));
 const config=aiProvider(env);
 if(!config.enabled){report({probe:'ai',error:'not_configured'});process.exitCode=1}else{
  await probe('ai',config.endpoint,{method:'POST',headers:config.headers,body:JSON.stringify({model:config.models.question,messages:[{role:'user',content:'Reply with OK.'}],...generationOptions(config.endpoint,32,0),stream:false})});
  const {createGuide}=await import(new URL('./server/guide.mjs','file://'+process.cwd()+'/'));
  const start=Date.now();
  const fixedSource={id:'ops-aunesis',provider:'wikipedia',url:'https://en.wikipedia.org/wiki/Aunesis',title:'Aunesis',language:'en',kind:'history',scope:'place',placeIds:['wiki:en:1'],retrievedAt:null,publishedAt:null,updatedAt:null,revision:'fixed-diagnostic',text:'Aunesis was a coastal town of ancient Pamphylia or of Cilicia, inhabited during Roman times. It was the port of Hamaxia. Its site is located below Hamaxia, in Turkey.',license:{id:'CC-BY-SA-4.0',url:'https://creativecommons.org/licenses/by-sa/4.0/',policyId:'wikimedia-cc-by-sa',attribution:'English Wikipedia contributors, fixed diagnostic excerpt'}};
  const guide=createGuide({env,collectSources:async()=>({place:{id:'wiki:en:1',refs:[{provider:'wikipedia',language:'en',pageId:1}],names:{original:'Aunesis'}},documents:[fixedSource,{...fixedSource,id:'ops-aunesis-review'}],statuses:[],fingerprint:'fixed-diagnostic-v3'}),fetchFn:async(...args)=>{
   const response=await fetch(...args);
   if(!response.ok)report({probe:'ai-story-upstream',status:response.status,error:await errorBody(response.clone())});
   return response;
  }});
  try{
   const story=await guide.run({action:'story',language:'ru',placeId:'wiki:en:1',place:{title:'Aunesis',source:'https://en.wikipedia.org/wiki/Aunesis',text:'Aunesis was a coastal town of ancient Pamphylia or of Cilicia, inhabited during Roman times. It was the port of Hamaxia. Its site is located below Hamaxia, in Turkey.'}});
   report({probe:'ai-story',provider:config.provider,valid:true,language:story.language,blocks:story.blocks.length,durationMs:Date.now()-start});
  }catch(error){report({probe:'ai-story',valid:false,status:error.status||null,error:clean(error.message),durationMs:Date.now()-start});process.exitCode=1}
 }
}else{report({error:'unsupported_operation'});process.exitCode=1}

