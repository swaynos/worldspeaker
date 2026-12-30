import test from 'node:test';
import assert from 'node:assert/strict';
import {readonlyAdministrationTools} from '../administration/readonly-tools.mjs';
const channel='2000000000000000001',guild='1000000000000000001',sender='323456789012345678';
const binding={channel,guild,account:'default',agent:'zeus'};
function fixture(t){
  let active=true,posting=true;
  const calls=[];
  const ctx={agentId:'zeus',agentAccountId:'default',messageChannel:'discord',nativeChannelId:channel,
    requesterSenderId:sender,runId:'run',sessionId:'session',inputProvenance:{kind:'external_user'},
    assertInvocationCurrent(){if(!active)throw Error('Ended')}};
  t.mock.method(globalThis,'fetch',async url=>{
    if(url.endsWith('/channels/'+channel))return Response.json({id:channel,type:0,guild_id:guild,permission_overwrites:[]});
    if(url.endsWith('/guilds/'+guild))return Response.json({id:guild,roles:[{id:guild,permissions:posting?'3072':'1024'}]});
    return Response.json({user:{id:sender},roles:[]});
  });
  const tools=readonlyAdministrationTools(ctx,binding,()=>({token:'fixture-only'}),async request=>{
    request.assertCurrent();calls.push(request);return {status:'verified',observation:{players:[]}};
  });
  return {ctx,tools,calls,end(){active=false},revoke(){posting=false}};
}
test('read-only tools select fixed operations and host requester, never caller-selected identities',async t=>{
  const f=fixture(t);
  await f.tools[0].execute('call-1',{});
  const result=await f.tools[1].execute('call-2',{});
  assert.deepEqual(f.calls.map(x=>x.operation),['server.status','players.list']);
  assert.equal(f.calls[0].requester.sender,sender);
  assert.equal(result.details.status,'verified');
  assert.equal(JSON.parse(result.content[0].text).status,'verified');
});
test('tool arguments cannot inject commands, targets, senders or hidden properties',async t=>{
  const f=fixture(t);
  for(const args of [{command:'op Steve'},{operation:'service.restart'},{sender:'other'},null,[]]){
    await assert.rejects(f.tools[0].execute('call',args),/request unavailable/);
  }
  assert.equal(f.calls.length,0);
});
test('tools cannot dispatch after revocation, cancellation or host invocation expiry',async t=>{
  const f=fixture(t);f.revoke();
  await assert.rejects(f.tools[0].execute('call',{}),/authority unavailable/);
  f.end();await assert.rejects(f.tools[1].execute('call',{}),/Ended/);
  assert.equal(f.calls.length,0);
});
test('Minecraft receives no administrative tools even with the Zeus agent and channel-like session key',t=>{
  const f=fixture(t);
  assert.equal(readonlyAdministrationTools({...f.ctx,messageChannel:'worldspeaker'},binding,()=>({}),()=>{}),null);
});
test('aborted invocation is rejected before permission checks or transport',async t=>{
  const f=fixture(t);
  await assert.rejects(f.tools[0].execute('call',{},AbortSignal.abort()),/request unavailable/);
  assert.equal(f.calls.length,0);
});
