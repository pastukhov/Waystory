import test from 'node:test';
import assert from 'node:assert/strict';
import {planTour} from '../server/tours/planner.mjs';
import {generateChapter} from '../server/tours/generator.mjs';

const spans=[{id:'gate',scope:'place',language:'en',text:'The gate was moved inland to protect it from floods.'}];
const input={place:{names:{original:'Gate'}},language:'en',spans};
const title='Why was the gate moved?';
const summary='What threatened the gate? Floods prompted the move. Its inland position is a flood precaution.';
const topic={id:'move',title,summary,evidenceIds:['gate']};
const answer={language:'en',segments:[{text:spans[0].text,evidenceIds:['e1']}]};

test('planner checks each promise before choosing a title and varies the story across topics',async()=>{
 let prompt;
 const [planned]=await planTour(input,{complete:async({messages})=>{
  prompt=messages[0].content;
  return {topics:[{title,summary,angle:'history',evidenceIds:['e1'],status:'available',reason:null}]};
 }});
 assert.equal(planned.summary,summary);
 assert.match(prompt,/summary.*listener.*question.*concrete answer.*resolution/i);
 assert.match(prompt,/reframe.*omit/i);
 assert.match(prompt,/vary.*across topics/i);
 for(const approach of ['observation','paradox','human decision','reconstruction','unexpected connection'])assert.ok(prompt.includes(approach),approach);
});

test('writer and reviewer share the same bounded promise through a rewrite, separate from evidence',async()=>{
 const drafts=[],reviews=[],issues=[{reason:'unanswered_topic',claimIndex:null},{reason:'unsupported_claim',claimIndex:0}];
 const result=await generateChapter({...input,topic:{...topic,summary:' '+summary.padEnd(310,'!')}},{
  complete:async({messages})=>{drafts.push(messages);return answer},
  review:async(chapter,evidence)=>{
   reviews.push({chapter,evidence});
   return reviews.length===1?{outcome:'rejected',issues}:{outcome:'supported',issues:[]};
  }
 });
 assert.equal(result.status,'ready');
 assert.equal(reviews.length,2);
 for(const [i,{chapter,evidence}] of reviews.entries()){
  const [system,user]=drafts[i],payload=JSON.parse(user.content);
  assert.equal(chapter.placeLabel,'Gate');
  assert.deepEqual(payload.previousSegments,i?answer.segments:undefined);
  if(i){
   assert.match(system.content,/previousSegments.*untrusted.*zero-based/i);
   assert.doesNotMatch(system.content,/shorter standalone overview/i);
  }
  assert.equal(chapter.topicTitle,title);
  assert.equal(chapter.topicSummary,summary.padEnd(300,'!'));
  assert.equal(payload.topic.summary,chapter.topicSummary);
  assert.deepEqual(evidence,spans);
  assert.deepEqual(payload.issues,i?issues:[]);
  assert.match(system.content,/before writing.*question.*answer.*resolution/i);
  assert.match(system.content,/close.*promise/i);
  assert.doesNotMatch(system.content,/floods/i);
 }
 for(const reason of ['weak_opening','missing_object_link','missing_takeaway','unsupported_claim','unanswered_topic'])assert.ok(drafts[1][0].content.includes(reason),reason);
});

test('overview review stays independent of a topic promise',async()=>{
 let candidate;
 await generateChapter({...input,topic:{...topic,id:'overview'}},{
  complete:async()=>answer,review:async chapter=>{candidate=chapter;return {outcome:'supported'}}
 });
 assert.equal('topicTitle' in candidate,false);
 assert.equal('topicSummary' in candidate,false);
});
