import test from 'node:test';
import assert from 'node:assert/strict';
import {observationTools} from '../world-observation.mjs';
import {validateDraft} from '../protocol.ts';
const terms={intent:'propose',payment:'minecraft:diamond',paymentCount:'2',reward:'minecraft:stone',rewardCount:'1'};
function fixture(){
 const turn={live:()=>true,agent:'zeus',player:'alice',peer:'opaque',run:'run'};
 const ctx={sessionKey:'s',agentId:'zeus',requesterSenderId:'alice',nativeChannelId:'opaque',messageChannel:'worldspeaker',agentAccountId:'default',runId:'run'};
 const pending=new Map([['s',turn]]);
 const tool=observationTools(pending,ctx,validateDraft).find(t=>t.name==='worldspeaker_draft');
 return {turn,ctx,pending,tool};
}
test('one immutable nonbinding draft; reject injected authority and bad quantities',async()=>{
 const {turn,tool}=fixture();
 for(const patch of [{intent:'accept'},{playerId:'bob'},{consent:true},{repository:'chest'},{price:1},{paymentCount:2},{rewardCount:'0'},{payment:'bad id'}])await assert.rejects(tool.execute('id',{...terms,...patch}));
 assert.equal(turn.draft,undefined);
 const args={...terms},result=await tool.execute('id',args);
 assert.equal(result.details.authorized,false);
 assert.match(result.details.status,/No items have moved.*explicit player confirmation/);
 assert.doesNotMatch(tool.description,/Trading is disabled/);
 assert.match(tool.description,/current player message/);
 args.rewardCount='8';assert.deepEqual(turn.draft,terms);await assert.rejects(tool.execute('again',terms));
});
test('late, foreign and unprepared tool calls cannot stage terms',async()=>{
 for(const patch of [{run:'other'},{sent:true},{terminal:true},{failed:true},{live:()=>false}]){
  const f=fixture();Object.assign(f.turn,patch);await assert.rejects(f.tool.execute('id',terms));assert.equal(f.turn.draft,undefined);
 }
 const f=fixture();f.ctx.requesterSenderId='bob';await assert.rejects(f.tool.execute('id',terms));
 const g=fixture();g.pending.clear();await assert.rejects(g.tool.execute('id',terms));
});
test('a later player message can revise terms in the same session without reviving an old tool',async()=>{
 const f=fixture();
 await f.tool.execute('first',terms);
 const next={...f.turn,run:'next-run',candidate:undefined,draft:undefined};
 f.pending.set('s',next);
 const tool=observationTools(f.pending,{...f.ctx,runId:'next-run'},validateDraft).find(t=>t.name==='worldspeaker_draft');
 const revised={...terms,paymentCount:'16'};
 assert.equal((await tool.execute('revised',revised)).details.authorized,false);
 assert.deepEqual(next.draft,revised);
 assert.deepEqual(f.turn.draft,terms);
 await assert.rejects(f.tool.execute('stale',revised));
 await assert.rejects(tool.execute('duplicate',revised));
});
