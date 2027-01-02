import {t} from './i18n.mjs';
import {estimatedSeconds} from './duration.mjs';
const views=new WeakMap();
const angles={detail:'Что рассмотреть',people:'Люди',history:'История места',technical:'Технические подробности'};
const intents={notice:'Что здесь заметить?',explain:'Как и почему?',past:'Что здесь происходило?'};
function startingPoints(tour){
 // Older plans only describe angles. Never infer a question from the title.
 const legacy=tour.topics.every(topic=>!Object.hasOwn(topic,'intent'));
 const labels=legacy?angles:intents;
 const choices=[];
 for(const [key,label] of Object.entries(labels)){
  const topic=tour.topics.find(topic=>(legacy?topic.angle:topic.intent)===key&&
   tour.chapters.some(c=>c.topicId===topic.id&&['ready','planned','generating'].includes(c.status)));
  if(topic)choices.push({topic,label});
 }
 return choices;
}
export function renderTour(container,tour,options={}){
 const {onReplan,onPrimary,onTopic,onRetry,onAsk,selected,action='start',completedChapterIds=[]}=options;
 const previous=views.get(container),same=previous&&previous.id===tour?.id;
 const view=same?previous:{id:tour?.id,reader:null,chapterId:null,text:null,filter:'',completed:new Set(completedChapterIds)};views.set(container,view);
 const focused=container.contains(document.activeElement)?document.activeElement?.dataset?.tourFocus:null;
 const make=(tag,text,className)=>{const el=document.createElement(tag);if(text)el.textContent=text;if(className)el.className=className;return el};
 const button=(text,callback,key,value='',className='button secondary')=>{const b=make('button',text,className);b.type='button';b.dataset[key]=value;b.dataset.tourFocus=key+':'+value;b.onclick=callback;return b};
 const nodes=[];container.hidden=false;container.dataset.current=selected?.id||'';
 if(!tour||tour.status==='planning'){container.replaceChildren(make('p',t('Готовим план экскурсии…'),'muted'));return}
 if(tour.status==='failed'){container.replaceChildren(make('p',t('Не удалось подготовить экскурсию. Попробуйте открыть место снова.'),'inline-message'));return}
 if(tour.status==='ready'&&action==='unavailable'){
  const insufficient=tour.chapters.length&&tour.chapters.every(c=>c.status==='insufficient');
  const note=make('p',t(insufficient?'Для экскурсии не хватило подтверждённых материалов.':'Нет доступных глав для прослушивания.'),'inline-message');
  note.setAttribute('role','status');
  container.replaceChildren(note);
  if(insufficient&&onReplan)container.append(button(t('Повторить поиск материалов'),()=>onReplan(tour.id),'tourReplan'));
  return;
 }
 const labels={preparing:'Готовим главу…',start:'Слушать экскурсию',resume:'Продолжить',continue:'Продолжить',pause:'Ⅱ Пауза',restart:'Слушать заново',retry:'Повторить главу'};
 if(action==='choose')nodes.push(make('p',t('Выберите главу ниже'),'muted'));
 else{
 const primary=button(t(labels[action]),onPrimary,'tourPrimary','','button primary');primary.disabled=['unavailable','preparing'].includes(action)||tour.status!=='ready';nodes.push(primary);
 }
 // Ask once on actual completion, not when opening saved progress. Never
 // interrupt continuous playback or send a question on the listener's behalf.
 for(const id of completedChapterIds){
  if(view.completed.has(id))continue;
  const c=tour.chapters.find(ch=>ch.id===id);
  if(c&&c.topicId!=='overview')view.feedback=tour.topics.find(topic=>topic.id===c.topicId);
 }
 view.completed=new Set(completedChapterIds);
 const redraw=()=>renderTour(container,tour,options);
 if(view.feedback){
  const topic=view.feedback,chapter=tour.chapters.find(ch=>ch.topicId===topic.id);
  if(!chapter||!view.completed.has(chapter.id))view.feedback=null;
  else{
   const box=make('div',null,'tour-feedback');
   box.dataset.tourFeedback=chapter.id;
   const reply=ask=>{
    view.feedback=null;
    redraw();
    if(ask)onAsk?.(topic);
    else container.querySelector('[data-tour-primary]')?.focus({preventScroll:true});
   };
   box.append(make('strong',topic.title),make('p',t('Глава ответила на ваш вопрос?')),
    button(t('Да, спасибо'),()=>reply(false),'tourAnswered',topic.id,'text-button'));
   if(onAsk)box.append(button(t('Остался вопрос'),()=>reply(true),'tourAsk',topic.id,'text-button'));
   nodes.push(box);
  }
 }
 const playTopic=(topicId,retry=false)=>{view.requestedTopic=topicId;return retry?onRetry?.(topicId):onTopic?.(topicId)};
 if(tour.status==='ready'&&action==='start'&&!view.filter&&!selected&&!options.cursor&&!tour.progress&&!completedChapterIds.length){
  const choices=startingPoints(tour);
  if(choices.length>1){
   const section=make('section',null,'tour-starts');
   section.append(make('h3',t('Что вам интересно?')));
   for(const {topic,label} of choices){
    const start=button('',()=>playTopic(topic.id),'tourStart',topic.id,'tour-start');
    start.setAttribute('aria-label',t('Слушать')+': '+t(label)+' · '+topic.title);
    const icon=make('span',null,'tour-play-icon');icon.setAttribute('aria-hidden','true');
    start.append(icon,make('strong',t(label)),make('small',topic.title));
    section.append(start);
   }
   nodes.push(section);
  }
 }
 nodes.push(make('h3',t('Главы экскурсии')));
 const available=Object.keys(angles).filter(key=>tour.topics.some(topic=>topic.angle===key));
 if(available.length>1){
  const filter=make('select',null,'tour-filter');
  filter.dataset.tourAngle='';filter.dataset.tourFocus='angle';
  filter.setAttribute('aria-label',t('Показать темы'));
  for(const key of ['',...available]){
   const option=make('option',t(angles[key]||'Все темы'));option.value=key;filter.append(option);
  }
  filter.value=view.filter;
  filter.onchange=()=>{view.filter=filter.value;redraw()};
  nodes.push(filter);
 }
 const list=make('ol',null,'tour-topics');list.setAttribute('aria-label',t('Главы экскурсии'));
 for(const [index,topicId] of ['overview',...tour.topics.map(topic=>topic.id)].entries()){
  const topic=tour.topics.find(t=>t.id===topicId),c=tour.chapters.find(c=>c.topicId===topicId);if(!c)continue;
  if(view.filter&&topic&&topic.angle!==view.filter)continue;
  const item=make('li',null,'tour-topic');item.dataset.tourChapter=c.id;
  const title=topic?.title||t('Обзор'),done=completedChapterIds.includes(c.id),current=c.id===selected?.id;
  const status=c.status==='ready'?(done?t('Прослушано')+' · ':'')+'≈ '+(estimatedSeconds(c.text)<60?estimatedSeconds(c.text)+' '+t('сек'):Math.round(estimatedSeconds(c.text)/60)+' '+t('мин')):c.status==='insufficient'?t('Недостаточно материалов по этой теме'):c.status==='failed'?t('Не удалось подготовить главу.'):c.status==='generating'?t('Готовим главу…'):t('Глава по запросу');
  const retry=c.status==='failed'&&c.error?.retryable;
  const recap=retry&&c.error.code==='verification_failed'&&topicId==='overview'&&tour.chapters.filter(v=>v.status==='ready'&&v.claims?.length).length>=2;
  const choose=button('',()=>playTopic(topicId,retry),retry?'tourRetry':'tourTopic',topicId,'tour-chapter-button');
  choose.setAttribute('aria-label',recap?t('Собрать обзор по готовым главам'):t(retry?'Повторить главу':'Слушать')+': '+title);choose.disabled=['failed','insufficient'].includes(c.status)&&!retry;choose.setAttribute('aria-current',current?'true':'false');
  choose.append(make('span',String(index+1),'tour-number'));
  const label=make('span',null,'tour-chapter-label');
  if(topic&&Object.hasOwn(angles,topic.angle)){
   const category=t(angles[topic.angle])+(topic.angle==='technical'?' · '+t('Только по выбору'):'');
   label.append(make('small',category,'tour-category'));
   choose.setAttribute('aria-label',choose.getAttribute('aria-label')+' · '+category);
  }
  label.append(make('strong',title),make('small',recap?t('Собрать обзор по готовым главам'):retry&&c.error.code==='verification_failed'?t('Текст не прошёл проверку. Нажмите, чтобы повторить.'):status));const icon=make('span',retry?'↻':current?'●':'','tour-chapter-icon'+(!retry&&!current?' tour-play-icon':''));icon.setAttribute('aria-hidden','true');choose.append(label,icon);item.append(choose);list.append(item);
 }nodes.push(list);
 const c=selected||tour.chapters.find(c=>c.topicId==='overview');
 if(c?.status==='ready'&&c.text){
  if(!view.reader){view.reader=make('details',null,'tour-reader');const summary=make('summary');summary.dataset.tourFocus='reader';view.reader.append(summary,make('div',null,'tour-reader-text'))}
  if((!view.reader.open||view.requestedTopic===c.topicId||!view.chapterId||view.chapterId===c.id)&&(view.chapterId!==c.id||view.text!==c.text)){if(view.requestedTopic===c.topicId)view.requestedTopic=null;view.chapterId=c.id;view.text=c.text;view.reader.firstChild.textContent=t('Читать главу')+': '+(tour.topics.find(v=>v.id===c.topicId)?.title||t('Обзор'));view.reader.lastChild.replaceChildren(...c.text.split(/\n\s*\n/u).map(p=>make('p',p)))}
  nodes.push(view.reader);
 }else if(view.reader?.open&&view.chapterId){nodes.push(view.reader)}
 // Reuse the reader so a voice state update cannot reset its disclosure/scroll.
 container.replaceChildren(...nodes);
 if(focused?.startsWith('tourStart:')&&selected){
  list.querySelector('[aria-current="true"]')?.focus();
 }else if(focused){const target=[...container.querySelectorAll('[data-tour-focus]')].find(el=>el.dataset.tourFocus===focused);target?.focus({preventScroll:true})}
}
