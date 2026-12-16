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
