import test from 'node:test';
import assert from 'node:assert/strict';
import {observationTools} from '../world-observation.mjs';
function fixture(){
 const turn={live:()=>true,agent:'zeus',player:'alice',peer:'opaque',run:'run',dimension:'minecraft:the_end'};
 const ctx={sessionKey:'s',agentId:'zeus',requesterSenderId:'alice',nativeChannelId:'opaque',messageChannel:'worldspeaker',agentAccountId:'default',runId:'run'};
 const pending=new Map([['s',turn]]);
 return {turn,ctx,pending,bind:()=>observationTools(pending,ctx)};
}
test('deny foreign or background contexts before binding and after binding',async()=>{
 for(const patch of [{backgroundRun:true},{conversationRecall:true},{memoryFlush:true},{requesterSenderId:'bob'},{nativeChannelId:'other'},{sessionKey:'other'},{agentId:'other'},{messageChannel:'discord'},{agentAccountId:'other'},{runId:''}]){
  const a=fixture();Object.assign(a.ctx,patch);assert.equal(a.bind(),null);
  const b=fixture(),tool=b.bind()[1];Object.assign(b.ctx,patch);await assert.rejects(tool.execute('call',{}));
 }
});
test('deny stale closures, expired leases and unprepared runs',async()=>{
 for(const patch of [{terminal:true},{sent:true},{failed:true},{live:()=>false},{run:undefined},{run:'other'}]){
  const f=fixture(),tool=f.bind()[1];Object.assign(f.turn,patch);await assert.rejects(tool.execute('call',{}));
 }
 const f=fixture(),tool=f.bind()[1];f.pending.set('s',{...f.turn});await assert.rejects(tool.execute('call',{}));
});
test('single capture with no targeting or aborted calls',async()=>{
 const tool=fixture().bind()[1];await assert.rejects(tool.execute('call',{player:'bob'}));await assert.rejects(tool.execute('call',{},AbortSignal.abort()));
 const result=await tool.execute('call',{});
 assert.deepEqual(result.details,JSON.parse(result.content[0].text));
 assert.deepEqual(result.details,{dimension:'minecraft:the_end',asOf:'request_capture'});
 await assert.rejects(tool.execute('again',{}));
});
test('sky is opt-in, Overworld-only, untargetable and revoked with its request',async()=>{
 const sky=f=>f.bind().find(t=>t.name==='worldspeaker_sky');
 const f=fixture();f.turn.sky='rain_dark';assert.equal(sky(f),undefined);
 f.turn.dimension='minecraft:overworld';delete f.turn.sky;assert.equal(sky(f),undefined);
 f.turn.sky='rain_dark';const tool=sky(f);
 await assert.rejects(tool.execute('foreign',{player:'bob'}));
 assert.deepEqual((await tool.execute('read',{})).details,{weather:'rain',light:'dark',asOf:'request_dispatch'});
 await assert.rejects(tool.execute('repeat',{}));
 const g=fixture();Object.assign(g.turn,{sky:'clear_bright',dimension:'minecraft:overworld'});
 const stale=sky(g);g.pending.clear();await assert.rejects(stale.execute('late',{}));
});

test('sky rechecks the requesting player, run, account and transport lease on execution',async()=>{
 for(const patch of [{requesterSenderId:'bob'},{runId:'replacement'},{agentAccountId:'other'},
   {nativeChannelId:'foreign'},{backgroundRun:true},{memoryFlush:true},{conversationRecall:true},
   {messageChannel:'discord'},{sessionKey:'another'}]){
  const f=fixture();Object.assign(f.turn,{sky:'clear_dark',dimension:'minecraft:overworld'});
  const tool=f.bind().find(t=>t.name==='worldspeaker_sky');
  Object.assign(f.ctx,patch);await assert.rejects(tool.execute('read',{}));
  assert.equal(f.turn.skyRead,undefined);
 }
 const f=fixture();Object.assign(f.turn,{sky:'rain_dark',dimension:'minecraft:overworld'});
 const tool=f.bind().find(t=>t.name==='worldspeaker_sky');
 await assert.rejects(tool.execute('aborted',{},AbortSignal.abort()));
 f.turn.live=()=>false;await assert.rejects(tool.execute('disconnected',{}));
 assert.equal(f.turn.skyRead,undefined);
});
