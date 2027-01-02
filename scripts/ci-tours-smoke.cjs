// Deterministic signed-in tour fixtures; no paid providers or production auth bypass.
const assert=require('node:assert/strict');
const {chromium}=require('playwright');
(async()=>{
 const {createApp}=await import('../server/index.mjs');const app=createApp({env:{}});await new Promise(r=>app.listen(0,'127.0.0.1',r));let browser;
 try{browser=await chromium.launch({headless:true});for(const language of ['ru','en']){
  const ctx=await browser.newContext({locale:language==='ru'?'ru-RU':'en-GB',viewport:{width:390,height:844}}),page=await ctx.newPage(),errors=[],posts=[];page.on('pageerror',e=>errors.push(e.message));page.setDefaultTimeout(10000);
  let releaseHistory;const historyGate=new Promise(resolve=>releaseHistory=resolve);let expired=false,slow=false,expireText=null,signedOut=false;const ch=(topicId,status='ready')=>({id:'c-'+topicId,topicId,status,text:status==='ready'?(topicId==='overview'?(language==='ru'?'Усадьба сохранила планировку парка и парадный дворец. Здесь можно узнать об архитектуре и жизни владельцев. ':'The estate retains its park layout and ceremonial palace. Discover the architecture and the lives of its owners. ').repeat(5):'Verified '+topicId+' text.'):null,estimatedSeconds:70,error:status==='failed'?{code:language==='ru'?'verification_failed':'provider_timeout',retryable:true}:null});
  const tour={id:'tour-fixture',placeId:'wiki:ru:173387',language,status:'ready',topics:[{id:'history',angle:'history',intent:'past',title:language==='ru'?'История':'History',summary:'History summary'},{id:'park',angle:'detail',intent:'notice',title:language==='ru'?'Парк':'Park',summary:'Park summary'},{id:'failed',intent:'explain',title:language==='ru'?'Коллекция':'Collection'},{id:'slow',angle:'technical',intent:'explain',title:language==='ru'?'Подготовка':'Preparation'}],chapters:[ch('overview'),ch('history','planned'),ch('park'),ch('slow','planned'),ch('failed','failed')]};
  await ctx.addInitScript(()=>{Object.defineProperty(navigator,'geolocation',{value:{getCurrentPosition(success){queueMicrotask(()=>success({coords:{latitude:43.6,longitude:39.7,accuracy:20}}))}}});Object.defineProperty(window,'speechSynthesis',{value:undefined});window.fixtureAudio=[];window.Audio=class{constructor(){window.fixtureAudio.push(this);this.currentTime=0;this.duration=60}play(){return Promise.resolve()}pause(){}load(){}removeAttribute(){} };});
  await page.route('https://fonts.**/**',r=>r.abort());await page.route('**/api/session',r=>r.fulfill({json:{enabled:true,user:expired||signedOut?null:{name:'Pilot'}}}));await page.route('**/auth/logout',r=>{signedOut=true;return r.fulfill({json:{ok:true}})});await page.route('**/api/config',r=>r.fulfill({json:{ai:!expired,tours:!expired,tts:!expired,multisource:true}}));
  const place={id:tour.placeId,refs:[{provider:'wikipedia',language:'ru',pageId:173387}],names:{original:'Кусково',[language]:language==='ru'?'Кусково':'Kuskovo'},coordinates:{lat:55.73,lon:37.81},sourceIds:[]};
  const startupRequests=[];page.on('request',r=>{const path=new URL(r.url()).pathname;if(/^\/api\/tours(?:\/[^/]+)?$/.test(path)||path==='/api/places/resolve'||path==='/api/speech')startupRequests.push(path)});
  await page.route('**/api/places/nearby?**',r=>{const q=new URL(r.request().url()).searchParams;assert.equal(q.get('lat'),'43.6');assert.equal(q.get('lon'),'39.7');return r.fulfill({json:{places:Array.from({length:5},(_,i)=>({id:'osm:node:'+String(100+i),refs:[{provider:'osm',kind:'node',id:String(100+i)}],names:{original:'Nearby '+i,[language]:'Nearby '+i},coordinates:{lat:43.6,lon:39.7},sourceIds:[]})),sources:[],statuses:[]}})});
  await page.route('**/api/places/search?**',r=>r.fulfill({json:{places:[place,{id:'osm:node:2',refs:[{provider:'osm',kind:'node',id:'2'}],names:{original:'Second',[language]:'Second'},sourceIds:[]}],sources:[],statuses:[]}}));await page.route('**/api/places/resolve',r=>r.fulfill({json:{place,sources:[]}}));await page.route('**/api/places/enrich',r=>{posts.push('legacy-enrich');return r.fulfill({json:{officialLinks:[]}})});
  await page.route('https://*.wikipedia.org/**',r=>r.fulfill({json:{query:{pages:{173387:{pageid:173387,title:place.names[language],extract:'Original source paragraph.\n\nSecond source paragraph.',fullurl:'https://ru.wikipedia.org/?curid=173387'}}}}}));
  await page.route('**/api/guide',r=>{if(r.request().postDataJSON().action==='question'){posts.push('question');return r.fulfill({json:{text:'Verified answer.'}})}posts.push('legacy-guide');return r.fulfill({status:500,json:{error:'Legacy story must not run'}})});
  const exhausted={...tour,id:'459fdcd9-e879-4ea2-9a17-65116befea37',topics:[],chapters:[ch('overview','insufficient')]};
  await page.route('**/api/tours',r=>r.request().postDataJSON().placeId==='osm:node:2'?r.fulfill({status:503,json:{error:'Unavailable'}}):r.fulfill({json:{tourId:tour.id,status:'ready',tour}}));
  await page.route('**/api/tours',r=>r.fulfill({json:{tourId:exhausted.id,status:'ready',tour:exhausted}}),{times:1});
  await page.route('**/api/tours/tour-fixture',r=>r.fulfill({status:expired?401:200,json:expired?{error:{code:'auth_required',message:'Sign in',retryable:false,diagnosticId:'auth'}}:tour}));
  await page.route('**/api/tours/tour-fixture/progress',r=>{tour.progress=r.request().postDataJSON();return r.fulfill({json:tour.progress})});
  await page.route('**/api/tours/tour-fixture/chapters/**',async r=>{const url=new URL(r.request().url()),topic=url.pathname.split('/')[5];posts.push(topic);if(topic==='history')await historyGate;if(slow&&topic==='slow')await new Promise(resolve=>setTimeout(resolve,350));const c=ch(topic);tour.chapters[tour.chapters.findIndex(v=>v.topicId===topic)]=c;return r.fulfill({json:c})});
  await page.route('**/api/speech',r=>{if(r.request().postDataJSON().text===expireText)expired=true;return r.fulfill({status:expired?401:200,body:expired?'{}':Buffer.from('audio'),contentType:expired?'application/json':'audio/wav'})});
  const end=async()=>{await page.waitForFunction(()=>window.fixtureAudio.some(a=>a.onended));await page.evaluate(()=>{const a=window.fixtureAudio.find(a=>a.onended);a.onended()})};
  await page.goto('http://127.0.0.1:'+app.address().port);await page.locator('#search-input').fill('Kuskovo');await page.locator('#search-form').evaluate(el=>el.requestSubmit());await page.locator('.card-listen').first().click();
  const recap=await page.evaluate(async()=>{
   const {renderTour}=await import('/tours-view.mjs');
   const container=document.createElement('div'),topics=[{id:'one',title:'One'},{id:'two',title:'Two'}];
   const failed={id:'overview',topicId:'overview',status:'failed',error:{code:'verification_failed',retryable:true}};
   const chapters=[failed,...topics.map(t=>({id:t.id,topicId:t.id,status:'ready',text:t.title,claims:[{text:t.title}]}))];
   let requested;
   renderTour(container,{id:'recap',status:'ready',topics,chapters},{onRetry:id=>{requested=id}});
   const button=container.querySelector('[data-tour-retry="overview"]');button.click();
   return {requested,label:button.getAttribute('aria-label'),hint:button.querySelector('small').textContent};
  });
  assert.equal(recap.requested,'overview');assert.equal(recap.label,recap.hint);
  assert.equal(recap.hint,language==='ru'?'Собрать обзор по готовым главам':'Build an overview from ready chapters');
  const panel=page.locator('#tour-panel');
  await panel.locator('[data-tour-replan]').waitFor();
  assert.match(await panel.innerText(),language==='ru'?/не хватило подтверждённых материалов/:/not enough verified material/);
  assert.equal(await panel.locator('[data-tour-primary]').count(),0);
  const retryRequest=page.waitForRequest(r=>r.url().endsWith('/api/tours'));
  await panel.locator('[data-tour-replan]').click();
  assert.equal((await retryRequest).postDataJSON().retryTourId,exhausted.id);
  await page.locator('[data-tour-primary]').waitFor();assert.equal(await page.locator('#story-play').isVisible(),false);assert.equal(await page.locator('.tour-reader').evaluate(el=>el.open),false);assert.equal(await page.locator('.tour-topics details').count(),0);assert.equal(await page.locator('.tour-topic').count(),5);assert.equal(posts.includes('legacy-guide'),false);assert.equal(posts.includes('legacy-enrich'),false);assert.equal(await page.locator('.depth-switch').isVisible(),false);assert.equal(await page.locator('#story-text h3').count(),0);assert.equal(await page.locator('#story-text .source-paragraph').count(),2);
  const starts=panel.locator('[data-tour-start]');
  assert.equal(await starts.count(),3);
  assert.equal(await panel.locator('[data-tour-start]:not([data-tour-topic])').count(),0);
  const prompts=language==='ru'
   ?['Что здесь заметить?','Как и почему?','Что здесь происходило?']
   :['What should I look for?','How and why?','What happened here?'];
  for(const [j,i] of [1,3,0].entries()){
   const row=panel.locator('[data-tour-start="'+tour.topics[i].id+'"]');
   assert.equal(await row.locator('.tour-category').textContent(),prompts[j]+(tour.topics[i].angle==='technical'?(language==='ru'?' · Только по выбору':' · Manual playback only'):''));
   assert.equal(await row.locator('strong').textContent(),tour.topics[i].title);
   assert.equal(await row.locator('small').count(),2);
  }
  assert.match(await panel.locator('[data-tour-start="park"]').innerText(),/≈/);
  await page.setViewportSize({width:320,height:740});
  assert.ok(await starts.evaluateAll(items=>items.every(b=>b.clientWidth>=b.scrollWidth&&b.clientHeight>=44)));
  await page.setViewportSize({width:390,height:844});
  const variants=await page.evaluate(async tour=>{
   const {renderTour}=await import('/tours-view.mjs');
   const choices=(topics,options={})=>{
    const container=document.createElement('div');
    renderTour(container,{...tour,topics},{onTopic(){},...options});
    return [...container.querySelectorAll('[data-tour-start] .tour-category')].map(el=>el.textContent);
   };
   const legacy=tour.topics.map(({intent,...topic})=>topic);
   const [history,park,failed,slow]=tour.topics;
   return [choices(legacy),choices([history,{...park,intent:null},failed]),
    choices([history,park,{...slow,intent:'notice'}]),choices(tour.topics,{action:'preparing'}),
    choices(tour.topics,{completedChapterIds:['c-overview']})];
  },tour);
  assert.deepEqual(variants[0].sort(),(language==='ru'?['История места','Что рассмотреть','Технические подробности · Только по выбору']:['Place story','What to look for','Technical details · Manual playback only']).sort());
  assert.deepEqual(variants.slice(1),[[],language==='ru'?['Что здесь происходило?','Что здесь заметить?']:['What happened here?','What should I look for?'],[],[]]);
  const filter=panel.locator('[data-tour-angle]');
  assert.equal(await filter.count(),1);
  await filter.selectOption('detail');
  assert.equal(await starts.count(),0);
  assert.equal(await panel.locator('[data-tour-topic="history"]').count(),0);
  assert.equal(await panel.locator('[data-tour-topic="park"]').count(),1);
  await filter.selectOption('');
  assert.equal(await panel.locator('.tour-topic').count(),5);
  assert.equal(await panel.locator('[data-tour-feedback]').count(),0);
  if(process.env.NAVIGATION_SCREENSHOT_DIR){const dir=process.env.NAVIGATION_SCREENSHOT_DIR;require('node:fs').mkdirSync(dir,{recursive:true});await page.screenshot({path:dir+'/'+language+'-tour-ready-390.png'});await page.locator('.tour-reader summary').click();await page.locator('.tour-reader summary').evaluate(el=>el.scrollIntoView({block:'start'}));await page.screenshot({path:dir+'/'+language+'-tour-reader-390.png'});await page.locator('.tour-reader summary').click();await page.locator('#story-dialog').evaluate(el=>el.scrollTop=0)}
  // Keyboard activation plays just one chapter, replacing even a pinned overview.
  await page.locator('.tour-reader summary').click();
  await panel.locator('[data-tour-start="park"]').press('Enter');
  await page.waitForFunction(()=>window.fixtureAudio.some(a=>a.onended));
  assert.equal(await panel.getAttribute('data-current'),'c-park');
  assert.equal(await starts.count(),0);
  assert.equal(await page.evaluate(()=>document.activeElement.dataset.tourTopic),'park');
  assert.equal(await page.locator('.tour-reader-text').textContent(),'Verified park text.');
  await end();
  await panel.locator('[data-tour-feedback="c-park"]').waitFor();
  assert.equal(await panel.getAttribute('data-current'),'c-park');
  assert.equal(await starts.count(),0);
  // Start the full-tour scenario with a clean cursor.
  await page.goto('about:blank');
  delete tour.progress;
  await page.goto('http://127.0.0.1:'+app.address().port);
  await page.evaluate(()=>localStorage.removeItem('waystory-tour-cursor'));
  await page.locator('#search-input').fill('Kuskovo');
  await page.locator('#search-form').evaluate(el=>el.requestSubmit());
  await page.locator('.card-listen').first().click();
  await panel.locator('[data-tour-start="park"]').waitFor();
  await page.locator('[data-tour-primary]').focus();await page.keyboard.press('Enter');await page.waitForFunction(()=>document.querySelector('#player-state').textContent.includes('Verified')||document.body.classList.contains('playing'));assert.equal(await page.locator('[data-tour-primary]').evaluate(el=>el===document.activeElement),true);assert.equal(await page.locator('.tour-reader').evaluate(el=>el.open),false);await page.locator('[data-close="story-dialog"]').click();assert.equal(await page.locator('.player-depth').isVisible(),false);await page.locator('.player-depth [data-depth="0"]').evaluate(el=>el.click());assert.equal(await page.locator('#tour-panel').getAttribute('data-current'),'c-overview');assert.equal(await page.evaluate(()=>document.body.classList.contains('playing')),true);await page.locator('#reopen-story').click();await page.locator('.tour-reader summary').click();await page.evaluate(()=>window.openReader=document.querySelector('.tour-reader'));await end();await page.waitForFunction(()=>document.querySelector('#tour-panel').dataset.current==='c-history');assert.equal(await page.locator('.tour-reader').evaluate(el=>el===window.openReader),true);assert.equal(await page.locator('[data-tour-primary]').isDisabled(),true);releaseHistory();await page.waitForFunction(()=>window.fixtureAudio.some(a=>a.onended));assert.equal(await page.locator('.tour-reader').evaluate(el=>el.open),true);assert.match(await page.locator('.tour-reader summary').textContent(),language==='ru'?/Обзор/:/Overview/);await page.locator('.tour-reader summary').click();assert.equal(await page.evaluate(()=>JSON.parse(localStorage.getItem('waystory-history')||'[]').some(p=>p.placeId==='wiki:ru:173387')),true);assert.equal(await page.locator('#story-text .heard').count(),0);
  await page.waitForFunction(()=>document.querySelector('#tour-panel').dataset.current==='c-history');await end();await page.waitForFunction(()=>document.querySelector('#tour-panel').dataset.current==='c-park');
  const feedback=panel.locator('[data-tour-feedback="c-history"]');
  await feedback.waitFor();
  assert.ok((await feedback.textContent()).includes(tour.topics[0].title));
  await feedback.locator('[data-tour-ask]').click();
  assert.equal(await page.locator('#question-input').evaluate(el=>el===document.activeElement),true);
  assert.equal(posts.includes('question'),false);
  assert.equal(await feedback.count(),0);
  assert.equal(await page.locator('#question-input').inputValue(),'');
  assert.ok((await page.locator('#question-context').textContent()).includes(tour.topics[0].title));
  await page.locator('#question-input').fill('Why?');
  const sent=page.waitForRequest(r=>r.url().endsWith('/api/guide')&&r.postDataJSON().action==='question');
  await page.locator('#question-form').evaluate(el=>el.requestSubmit());
  assert.equal((await sent).postDataJSON().question,tour.topics[0].title+' — Why?');
  await page.locator('#question-context').waitFor({state:'hidden'});
  // Explicit TOC choice replaces a pinned open reader despite intermediate redraws.
  await page.locator('.tour-reader summary').click();await page.locator('[data-tour-topic="history"]').click();await page.waitForFunction(()=>document.querySelector('#tour-panel').dataset.current==='c-history');assert.equal(await page.locator('.tour-reader').evaluate(el=>el.open),true);assert.match(await page.locator('.tour-reader summary').textContent(),language==='ru'?/История/:/History/);assert.equal(await page.locator('.tour-reader-text').textContent(),'Verified history text.');await end();await page.locator('[data-tour-topic="park"]').click();await page.locator('.tour-reader summary').click();
  if(language==='ru')assert.match(await page.locator('[data-tour-retry="failed"]').textContent(),/Текст не прошёл проверку/);
  const retryChapter=page.waitForRequest(r=>r.method()==='POST'&&r.url().endsWith('/chapters/failed/retry'));
  await page.locator('[data-tour-retry="failed"]').click();await retryChapter;await page.waitForFunction(()=>document.querySelector('#tour-panel').dataset.current==='c-failed');assert.ok(posts.includes('failed'));
  // Change selection while an accepted generation response is still pending.
  slow=true;const pending=page.waitForRequest(r=>r.url().endsWith('/chapters/slow'));await page.locator('[data-tour-topic="slow"]').click();await pending;await page.locator('[data-tour-topic="park"]').click();await page.waitForFunction(()=>document.querySelector('#tour-panel').dataset.current==='c-park'&&window.fixtureAudio.some(a=>a.onended));await page.waitForTimeout(450);assert.equal(await page.locator('#tour-panel').getAttribute('data-current'),'c-park');
  // Reload far from the saved place: discover current surroundings without reopening it.
  await page.waitForFunction(()=>window.fixtureAudio.some(a=>a.onended));await page.evaluate(()=>{const a=window.fixtureAudio.find(a=>a.onended);a.currentTime=12;a.ontimeupdate?.()});await page.locator('.tour-reader summary').click();await page.locator('[data-tour-primary]').click();assert.equal(await page.locator('.tour-reader').evaluate(el=>el.open),true);
  const savedCursor=await page.evaluate(()=>localStorage.getItem('waystory-tour-cursor'));assert.equal(JSON.parse(savedCursor).offsetSeconds,12);startupRequests.length=0;await page.reload();
  await page.waitForFunction(()=>document.querySelector('.card-title')?.textContent==='Nearby 0');await page.locator('#mode-note p').filter({hasText:language==='ru'?'ИИ-гид подключён':'AI guide connected'}).waitFor({state:'attached'});assert.equal(await page.locator('#story-dialog').evaluate(el=>el.open),false);assert.equal(await page.locator('#section-title').textContent(),language==='ru'?'Рядом с вами':'Near you');assert.equal(await page.locator('#player').isVisible(),false);assert.equal(await page.evaluate(()=>window.fixtureAudio.some(a=>a.onended)),false);assert.deepEqual(startupRequests,[]);assert.equal(await page.evaluate(()=>localStorage.getItem('waystory-tour-cursor')),savedCursor);
  // Local progress wins over an older server offset when the place is explicitly selected.
  tour.progress={...tour.progress,offsetSeconds:0};
  // Searching also leaves the saved tour closed; explicit selection restores it without autoplay.
  await page.locator('#search-input').fill('Kuskovo');await page.locator('#search-form').evaluate(el=>el.requestSubmit());await page.waitForFunction(()=>document.querySelector('.card-title')?.textContent==='Кусково'||document.querySelector('.card-title')?.textContent==='Kuskovo');assert.equal(await page.locator('#story-dialog').evaluate(el=>el.open),false);assert.deepEqual(startupRequests,[]);await page.locator('.card-listen').first().click();await page.locator('[data-tour-primary]').waitFor();assert.equal(await page.locator('#tour-panel').getAttribute('data-current'),'c-park');assert.equal(await page.evaluate(()=>window.fixtureAudio.some(a=>a.onended)),false);await page.locator('[data-tour-primary]').click();await page.waitForFunction(()=>window.fixtureAudio.some(a=>a.onended));assert.equal(await page.evaluate(()=>{const a=window.fixtureAudio.find(a=>a.onended);a.onloadedmetadata();return a.currentTime}),12);
  assert.equal(await starts.count(),0);
  // Question audio owns the dock; returning to the tour restores its cursor.
  await page.locator('#question-input').fill('Why?');await page.locator('#question-form').evaluate(el=>el.requestSubmit());await page.locator('#answer button').last().click();await page.waitForFunction(()=>window.fixtureAudio.some(a=>a.onended));await page.locator('[data-close="story-dialog"]').click();await page.locator('#player-pause').click();assert.equal(await page.evaluate(()=>document.body.classList.contains('playing')),false);await page.locator('#player-pause').click();await page.waitForFunction(()=>document.body.classList.contains('playing'));await page.locator('#reopen-story').click();await page.locator('#continue-story').click();await page.waitForFunction(()=>window.fixtureAudio.some(a=>a.onended));assert.equal(await page.locator('#tour-panel').getAttribute('data-current'),'c-park');assert.equal(await page.evaluate(()=>{const a=window.fixtureAudio.find(a=>a.onended);a.onloadedmetadata();return a.currentTime}),12);assert.ok(posts.includes('question'));assert.equal(posts.includes('legacy-guide'),false);
  // Finished answer audio releases the dock back to the saved tour.
  await page.locator('#answer button').last().click();await page.waitForFunction(()=>document.body.classList.contains('playing'));await end();await page.waitForFunction(()=>!document.body.classList.contains('playing'));await page.locator('[data-close="story-dialog"]').click();const afterAnswer=page.waitForRequest(r=>r.url().endsWith('/api/speech')&&r.postDataJSON().text==='Verified park text.');await page.locator('#player-pause').click();await afterAnswer;await page.waitForFunction(()=>document.body.classList.contains('playing'));await page.locator('#reopen-story').click();assert.equal(await page.evaluate(()=>{const a=window.fixtureAudio.find(a=>a.onended);a.onloadedmetadata();return a.currentTime}),12);
  // Idle after answer playback failure also continues the tour, rather than no-op resume.
  await page.locator('#answer button').last().click();await page.waitForFunction(()=>document.body.classList.contains('playing'));await page.evaluate(()=>window.fixtureAudio.find(a=>a.onended).onerror());await page.waitForFunction(()=>!document.body.classList.contains('playing'));await page.locator('[data-close="story-dialog"]').click();const afterError=page.waitForRequest(r=>r.url().endsWith('/api/speech')&&r.postDataJSON().text==='Verified park text.');await page.locator('#player-pause').click();await afterError;await page.waitForFunction(()=>document.body.classList.contains('playing'));await page.locator('#reopen-story').click();assert.equal(await page.evaluate(()=>{const a=window.fixtureAudio.find(a=>a.onended);a.onloadedmetadata();return a.currentTime}),12);
  // Auth expiration is shown at an audio boundary; user chooses continuation.
  await page.locator('[data-tour-topic="overview"]').click();await page.waitForFunction(()=>window.fixtureAudio.some(a=>a.onended));await end();expireText='Verified failed text.';const unauthorized=page.waitForResponse(r=>r.url().endsWith('/api/speech')&&r.status()===401);await page.locator('[data-tour-primary]').click();await unauthorized;assert.equal(await page.locator('#account-dialog').evaluate(el=>el.open),false);assert.equal(await page.locator('#tour-panel').getAttribute('data-current'),'c-park');await end();await page.waitForFunction(()=>document.querySelector('#account-dialog').open);assert.match(await page.locator('#story-message').textContent(),language==='ru'?/войдите снова/:/Sign in again/);expired=false;expireText=null;
  await page.locator('[data-close="account-dialog"]').click();await page.locator('[data-close="story-dialog"]').click();await page.locator('#account-open').click();await page.waitForFunction(()=>document.querySelector('#account-email').textContent===''&&document.querySelector('#account-logout').hidden===false);await page.locator('[data-close="account-dialog"]').click();await page.locator('#reopen-story').click();assert.equal(await page.evaluate(()=>window.fixtureAudio.some(a=>a.onended)),false);await page.locator('[data-tour-primary]').click();await page.waitForFunction(()=>window.fixtureAudio.some(a=>a.onended));
  for(const width of [320,390,412]){await page.setViewportSize({width,height:844});const b=await page.locator('#story-dialog').evaluate(el=>({width:el.clientWidth,scroll:el.scrollWidth}));assert.ok(b.scroll<=b.width+1,JSON.stringify(b))}assert.equal(await page.locator('#story-play').isVisible(),false);await page.locator('[data-tour-primary]').click();assert.equal(await page.evaluate(()=>document.body.classList.contains('playing')),false);await page.locator('[data-close="story-dialog"]').click();assert.equal(await page.locator('.player-depth').isVisible(),false);await page.locator('#search-input').fill('Kuskovo');await page.locator('#search-form').evaluate(el=>el.requestSubmit());await page.locator('.card-listen').nth(1).waitFor();await page.locator('.card-listen').nth(1).click();await page.waitForFunction(()=>document.querySelector('#tour-panel').textContent.includes('Could not load')||document.querySelector('#tour-panel').textContent.includes('Не удалось загрузить'));await page.locator('[data-close="story-dialog"]').click();const refreshed=page.waitForResponse(r=>r.url().endsWith('/api/config'));await page.locator('#account-open').click();await refreshed;await page.waitForTimeout(50);assert.equal(await page.locator('[data-tour-primary]').count(),0);assert.equal(await page.locator('#story-title').textContent(),'Second');await page.locator('#account-logout').click();await page.waitForFunction(()=>document.querySelector('#account-logout').hidden);assert.equal(await page.evaluate(()=>localStorage.getItem('waystory-tour-cursor')),null);assert.deepEqual(errors,[]);await ctx.close();console.log(language+': tour playback, next, retry, reload/manual resume, auth and source paragraphs passed');
 }}finally{await browser?.close();await new Promise(r=>app.close(r))}
})().catch(e=>{console.error(e);process.exitCode=1});
