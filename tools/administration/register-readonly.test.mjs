import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {registerReadonlyAdministration} from '../../companion/src/administration/register-readonly.mjs';

const guild='1000000000000000001',channel='2000000000000000001',sender='323456789012345678',message='423456789012345678';
function fixture(t){
  const hooks=new Map(),reports=[],calls=[];let factory,reads=0,posting=true,active=true;
  const context={agentId:'zeus',agentAccountId:'default',messageChannel:'discord',nativeChannelId:channel,
    requesterSenderId:sender,runId:'fixture-run',sessionId:'fixture-session',
    sessionKey:'agent:zeus:discord:channel:'+channel,
    assertInvocationCurrent(){if(!active)throw Error('Ended')}};
  const hook={channelId:'discord',accountId:'default',conversationId:channel,runId:context.runId,
    sessionKey:context.sessionKey,senderId:sender,messageId:message};
  const event={from:sender,senderId:sender,messageId:message,content:'PRIVATE_MESSAGE_TEXT'};
  t.mock.method(globalThis,'fetch',async url=>{
    reads++;
    if(url.endsWith('/channels/'+channel))return Response.json({id:channel,type:0,guild_id:guild,permission_overwrites:[]});
    if(url.endsWith('/guilds/'+guild))return Response.json({id:guild,roles:[{id:guild,permissions:posting?'3072':'1024'}]});
    return Response.json({user:{id:sender},roles:[]});
  });
  registerReadonlyAdministration({
    pluginConfig:{guild,channel,account:'default',agent:'zeus',endpoint:'https://fixture.invalid/v1/administration'},
    config:{channels:{discord:{token:'PRIVATE_TOKEN'}}},
    on(name,fn){hooks.set(name,fn)},
    registerTool(descriptor,options){factory={descriptor,options}}
  },{report:line=>reports.push(JSON.parse(line)),invoke:async(_binding,request)=>{
    request.assertCurrent();calls.push(request);
    return {version:1,status:'verified',operation:request.operation,requestId:createHash('sha256')
      .update(JSON.stringify([request.requester.sessionId,request.requester.runId,request.callId])).digest('hex'),
      observation:{players:[]}};
  }});
  return {hooks,reports,calls,context,hook,event,factory,reads:()=>reads,revoke(){posting=false},end(){active=false}};
}
test('deployed registration shape exposes only two read tools and observer/cleanup hooks',t=>{
  const f=fixture(t);
  assert.deepEqual([...f.hooks.keys()],['message_received','agent_end']);
  assert.equal(f.factory.descriptor.contextVersion,2);
  assert.deepEqual(f.factory.options.names,['worldspeaker_admin_status','worldspeaker_admin_players']);
  assert.equal(f.factory.descriptor.create(f.context).length,2);
  assert.equal(f.reads(),0);
});
test('native observation correlates factory, fresh permission and matching backend response without leaking identities',async t=>{
  const f=fixture(t);
  f.hooks.get('message_received')(f.event,f.hook);
  const tools=f.factory.descriptor.create(f.context);
  assert.equal((await tools[1].execute('fixture-call',{})).details.status,'verified');
  assert.equal(f.reads(),3);assert.equal(f.calls.length,1);
  const native=f.reports.find(r=>r.event==='WS-ADMIN-NATIVE-v1');
  assert.equal(native.accepted,true);
  const stages=f.reports.filter(r=>r.event==='WS-ADMIN-READ-v1');
  assert.deepEqual(stages.map(r=>r.stage),['invoked','native_resolved','permission_verified','backend_result']);
  assert.equal(stages.at(-1).responseMatches,true);
  assert.equal(stages.at(-1).eventHash,native.eventHash);
  const encoded=JSON.stringify(f.reports);
  for(const privateValue of [sender,message,contextKey(f),'PRIVATE_MESSAGE_TEXT','PRIVATE_TOKEN'])
    assert.equal(encoded.includes(privateValue),false);
});
function contextKey(f){return f.context.sessionKey}
test('missing native observation blocks dispatch even when the factory has eligible metadata',async t=>{
  const f=fixture(t),tools=f.factory.descriptor.create(f.context);
  await assert.rejects(tools[0].execute('call',{}),/Native Discord event unavailable/);
  assert.equal(f.reads(),0);assert.equal(f.calls.length,0);
  assert.equal(f.reports.at(-1).stage,'native_unavailable');
});
test('end cleanup revokes retained read tools and current posting revocation still denies',async t=>{
  const f=fixture(t);f.hooks.get('message_received')(f.event,f.hook);
  const tools=f.factory.descriptor.create(f.context);
  f.revoke();await assert.rejects(tools[0].execute('call',{}),/authority unavailable/);
  f.hooks.get('agent_end')({runId:f.context.runId},f.hook);
  await assert.rejects(tools[1].execute('call-2',{}),/Native Discord event unavailable/);
  assert.equal(f.calls.length,0);
});
test('foreign Discord conversations generate no native diagnostic or administrative authority',t=>{
  const f=fixture(t);
  f.hooks.get('message_received')(f.event,{...f.hook,conversationId:'2000000000000000002',sessionKey:'unrelated'});
  assert.equal(f.reports.length,0);
});
