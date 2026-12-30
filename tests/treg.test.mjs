import test from 'node:test';
import assert from 'node:assert/strict';
import {createPlaceStore} from '../server/places/store.mjs';
import {createSearchProvider} from '../server/sources/search-provider.mjs';
import {extractEvidence} from '../server/sources/extract.mjs';
import {createTourResearch} from '../server/tours/research.mjs';

const env={TREG_TOKEN:'test-only',WEB_SEARCH_PROVIDER_ORDER:'treg',WEB_SEARCH_MAX_CALLS_PER_DAY:'120',
  TAVILY_API_KEY:'other-key',BRAVE_SEARCH_API_KEY:'other-key'};
const context={names:['River Museum'],category:'museum',locality:'Hanoi',countryCode:'VN',
  identityLinks:['https://museum.example/'],coordinates:{lat:21.03,lon:105.85}};
function tregResponse(output,options){
  return Response.json({output,raw:{},_treg:{}},options);
}
function fixture(t,respond,settings=env){
  const store=createPlaceStore({dbPath:':memory:'});
  t.after(()=>store.close());
  const requests=[];
  const fetchFn=async(url,options)=>{
    requests.push({url,...options});
    return respond(url,options);
  };
  const make=()=>createSearchProvider({db:store.db,env:settings,fetchFn});
  return {requests,provider:make(),make};
}

test('discovery only calls fixed free tools with isolated credentials and no location payload',async t=>{
  const {provider,requests}=fixture(t,()=>tregResponse({results:[],places:[]}));
  const r=await provider.searchCandidates(context);
  assert.equal(r.calls,4);
  assert.deepEqual(requests.map(r=>r.url),['google.serp.maps','web.search','google.serp.organic','bing.serp.organic'].map(id=>'https://treg.to/call/treg.'+id+':free'));
  for(const request of requests){
    assert.equal(request.method,'POST');
    assert.equal(request.redirect,'error');
    assert.deepEqual(request.headers,{'X-Treg-Token':'test-only','Content-Type':'application/json','X-Treg-Route-Max-Cost':'0'});
    assert.equal(JSON.parse(request.body).q,'River Museum Hanoi VN');
    assert.doesNotMatch(request.body,/21\.03|105\.85|other-key|test-only/);
  }
  assert.doesNotMatch(JSON.stringify(r),/test-only|River Museum/);
});

test('maps checks name, category and distance before returning discovery links',async t=>{
  const row={name:'River Museum',address:'Hanoi',website:'https://museum.example/visit',latitude:21.03,longitude:105.85};
  const {provider}=fixture(t,()=>tregResponse({places:[{...row,website:'https://wrong.example/',latitude:44},row]}));
  const result=await provider.searchCandidates(context);
  assert.equal(result.calls,1);
  assert.deepEqual(result.candidates.map(c=>c.url),[row.website]);
  assert.equal(extractEvidence(result.candidates[0],{placeId:'museum'}),null);
});

test('web results accept native link fields, deduplicate and never grant model rights',async t=>{
  const row={link:context.identityLinks[0],title:'River Museum',description:'Hanoi',usagePolicyId:'web-search-reviewed'};
  const {provider}=fixture(t,()=>tregResponse({results:[null,row,row,{...row,link:'https://127.0.0.1/'}]}));
  const r=await provider.searchCandidates(context,{querySuffix:'collections'});
  assert.equal(r.calls,1);
  assert.equal(r.candidates.length,1);
  assert.equal(r.candidates[0].usagePolicyId,'treg-discovery-only');
  assert.equal(extractEvidence(r.candidates[0],{placeId:'museum'}),null);
});

for(const status of [401,402,403,429])test('Treg HTTP '+status+' stops all fallback and enters cooldown',async t=>{
  const {provider,requests}=fixture(t,()=>new Response('private',{status}));
  const result=await provider.searchCandidates(context);
  assert.equal(result.calls,1);
  assert.equal((await provider.searchCandidates(context)).calls,0);
  assert.equal(requests.length,1);
  assert.doesNotMatch(JSON.stringify(result),/test-only|private/);
});

test('missing key, unexpected charge, cancellation and exhausted daily quota fail closed',async t=>{
  const missing=fixture(t,()=>assert.fail(),{...env,TREG_TOKEN:''});
  assert.equal(missing.provider.enabled,false);
  const charged=fixture(t,()=>tregResponse({places:[]},{headers:{'X-Treg-Cost-Micro':'1'}}));
  assert.equal((await charged.provider.searchCandidates(context)).calls,1);
  const {provider,make,requests}=fixture(t,()=>tregResponse({places:[],results:[]}));
  await assert.rejects(provider.searchCandidates(context,{signal:AbortSignal.abort()}),{name:'AbortError'});
  for(let i=0;i<30;i++)await provider.searchCandidates(context,{maxProviderCalls:1});
  assert.equal(requests.length,30);
  const next=await make().searchCandidates(context,{maxProviderCalls:1});
  assert.equal(next.outcomes[0].reason,'budget_exhausted');
  assert.equal(requests[30].url,'https://treg.to/call/treg.web.search:free');
  const limited=fixture(t,()=>tregResponse({places:[],results:[]}),{...env,WEB_SEARCH_MAX_CALLS_PER_DAY:'2'});
  assert.equal((await limited.provider.searchCandidates(context)).calls,2);
  assert.equal((await limited.make().searchCandidates(context)).calls,0);
});

test('tour research shares twelve attempts across free engines and themes',async t=>{
  const {provider,requests}=fixture(t,()=>tregResponse({places:[],results:[]}));
  const research=createTourResearch({search:provider,collect:async()=>({documents:[],statuses:[]})});
  const result=await research({id:'museum',names:{original:'River Museum'},coordinates:context.coordinates,refs:[]});
  assert.equal(result.stats.searchCalls,12);
  assert.equal(requests.length,12);
  assert.equal(requests.filter(r=>r.url.endsWith('maps:free')).length,1);
});

test('uses only normalized output from Treg even when raw contains competing results',async t=>{
  const row={url:context.identityLinks[0],title:'River Museum',snippet:'Hanoi'};
  const {provider}=fixture(t,()=>Response.json({
    output:{results:[row],count:1},raw:{results:[{...row,snippet:'raw'}]},_treg:{}
  }));
  const r=await provider.searchCandidates(context,{querySuffix:'collections'});
  assert.equal(r.calls,1);
  assert.equal(r.candidates[0]?.snippet,'Hanoi');
});
