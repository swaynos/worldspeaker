import test from 'node:test';
import assert from 'node:assert/strict';
import {NativeDiscordEvents,registerNativeDiscordEvents} from '../../companion/src/administration/native-events.mjs';
import {bindMutationIngress} from '../../companion/src/administration/mutation-ingress.mjs';

const binding={agent:'zeus',account:'default',guild:'1000000000000000001',channel:'2000000000000000001'};
const sender='323456789012345678',message='423456789012345678';
function fixture(options){
  let clock=1000,active=true;
  const events=new NativeDiscordEvents(binding,{now:()=>clock,...options});
  const hook={channelId:'discord',accountId:'default',conversationId:binding.channel,
    sessionKey:'agent:zeus:discord:channel:'+binding.channel,runId:'native-run',senderId:sender,messageId:message};
  const input={from:sender,senderId:sender,messageId:message,content:'Teleport AdminFixture to OtherFixture'};
  const context={agentId:'zeus',agentAccountId:'default',messageChannel:'discord',nativeChannelId:binding.channel,
    sessionKey:hook.sessionKey,runId:hook.runId,sessionId:'native-session',requesterSenderId:sender,
    assertInvocationCurrent(){if(!active)throw Error('Invocation ended')}};
  return {events,hook,input,context,tick(value){clock=value},end(){active=false}};
}
const proposal=(native,{id='a'.repeat(64),state='awaiting_confirmation',expires=2000}={})=>({
  id,state,expires,origin:{...native.origin,message:'423456789012345677'}
});

test('native hook facts resolve only to their exact agent/account/channel/sender/session/run',()=>{
  const f=fixture();
  assert.equal(f.events.observe(f.input,f.hook),true);
  const native=f.events.resolve(f.context);
  assert.equal(native.origin.message,message);assert.equal(native.text,f.input.content);
  assert.equal(native.slot,0);assert.equal(native.sessionId,f.context.sessionId);
  for(const delta of [
    {agentId:'main'},{agentAccountId:'other'},{nativeChannelId:'2000000000000000002'},
    {requesterSenderId:'323456789012345679'},{sessionKey:'other'},{runId:'other'},
    {messageChannel:'worldspeaker'},{sessionId:undefined},{backgroundRun:{}},
    {inputProvenance:{kind:'internal_system'}},{memoryFlush:{}},{conversationRecall:{}}
  ])assert.throws(()=>f.events.resolve({...f.context,...delta}),/event unavailable/);
});
test('missing native facts, inconsistent hook IDs, threads and overlong content fail closed',()=>{
  for(const [inputDelta,hookDelta] of [
    [{messageId:undefined},{}],[{senderId:undefined},{}],[{threadId:'thread'},{}],
    [{runId:'other'},{}],[{sessionKey:'other'},{}],[{content:'x'.repeat(16385)},{}],
    [{},{runId:undefined}],[{},{sessionKey:undefined}],[{},{senderId:'323456789012345679'}],
    [{},{conversationId:'2000000000000000002'}],[{},{channelId:'worldspeaker'}]
  ]){
    const f=fixture();
    assert.equal(f.events.observe({...f.input,...inputDelta},{...f.hook,...hookDelta}),false);
    assert.throws(()=>f.events.resolve(f.context),/event unavailable/);
  }
});
test('duplicate delivery is stable; conflicting delivery poisons the run rather than choosing latest text',()=>{
  const f=fixture();
  assert.equal(f.events.observe(f.input,f.hook),true);
  const first=f.events.resolve(f.context);
  assert.equal(f.events.observe(f.input,f.hook),true);
  assert.deepEqual(f.events.resolve(f.context).origin,first.origin);
  assert.equal(f.events.observe({...f.input,content:'yes'},f.hook),false);
  assert.throws(()=>first.assertCurrent(),/event unavailable/);
  assert.throws(()=>f.events.resolve(f.context),/event unavailable/);
});
test('an observed run end revokes retained events and rejects late duplicate hooks',()=>{
  const f=fixture();
  f.events.observe(f.input,f.hook);
  const native=f.events.resolve(f.context);
  f.events.end({runId:f.hook.runId},f.hook);
  assert.throws(()=>native.assertCurrent(),/event unavailable/);
  assert.equal(f.events.observe(f.input,f.hook),false);
});
test('bounded event lifetime cannot revive after clock rollback',()=>{
  const f=fixture({ttlMillis:100});
  f.events.observe(f.input,f.hook);
  const native=f.events.resolve(f.context);
  f.tick(1100);assert.throws(()=>native.assertCurrent(),/event unavailable/);
  f.tick(1000);assert.throws(()=>native.assertCurrent(),/event unavailable/);
});
test('capacity pressure cannot evict a live event or resurrect a run lacking tombstone space',()=>{
  const f=fixture({limit:1});
  f.events.observe(f.input,f.hook);
  assert.equal(f.events.observe(f.input,{...f.hook,runId:'other-run'}),false);
  f.events.end({runId:f.hook.runId},f.hook);
  f.events.end({runId:'other-run'},{...f.hook,runId:'other-run'});
  assert.equal(f.events.observe(f.input,{...f.hook,runId:'other-run'}),false);
  assert.deepEqual(f.events.stats(),{events:0,ended:1});
});
test('yes binds only one fresh same-human pending proposal; ambiguity binds nothing',()=>{
  const f=fixture();f.input.content='Yes.';
  f.events.observe(f.input,f.hook);
  const native=f.events.resolve(f.context),pending=proposal(native);
  assert.equal(f.events.resolve(f.context,{pendingRecords:[pending]}).confirmationFor,pending.id);
  assert.equal(f.events.resolve(f.context,{pendingRecords:[pending,proposal(native,{id:'b'.repeat(64)})]}).confirmationFor,undefined);
  assert.equal(f.events.resolve(f.context,{pendingRecords:[proposal(native,{expires:1000})]}).confirmationFor,undefined);
  assert.equal(f.events.resolve(f.context,{pendingRecords:[{...pending,origin:{...pending.origin,sender:'323456789012345679'}}]}).confirmationFor,undefined);
});
test('quoted or reconstructed prompt content is not native confirmation',()=>{
  const f=fixture();f.input.content='Someone said "yes"; do not proceed.';
  f.events.observe(f.input,f.hook);
  const native=f.events.resolve(f.context);
  assert.equal(f.events.resolve(f.context,{pendingRecords:[proposal(native)]}).confirmationFor,undefined);
});
test('equal IDs across namespaces remain ambiguous until the native human names the namespace',()=>{
  const f=fixture();f.input.content='yes';f.events.observe(f.input,f.hook);
  const native=f.events.resolve(f.context),operation=proposal(native),schedule={...operation,namespace:'schedule'};
  assert.equal(f.events.resolve(f.context,{pendingRecords:[operation,schedule]}).confirmationFor,undefined);
  const explicit=fixture();explicit.input.content='confirm schedule '+operation.id;
  explicit.events.observe(explicit.input,explicit.hook);
  const selected=explicit.events.resolve(explicit.context,{pendingRecords:[operation,schedule]});
  assert.equal(selected.confirmationFor,operation.id);assert.equal(selected.confirmationNamespace,'schedule');
});
test('the legacy mutation binder cannot treat a schedule confirmation as an operation',async()=>{
  const f=fixture();f.input.content='yes';f.events.observe(f.input,f.hook);
  const native=f.events.resolve(f.context),record={...proposal(native),namespace:'schedule'};
  const ingress=bindMutationIngress({context:f.context,binding,nativeEvent:f.events.resolve(f.context,{pendingRecords:[record]}),
    getDiscord:()=>({token:'fixture-only'}),send(){throw Error('Must not dispatch')}});
  assert.throws(()=>ingress.confirm(),/ingress unavailable/);
});
test('hook helper registers only message observation and end cleanup',()=>{
  const hooks=new Map();
  const events=registerNativeDiscordEvents({on(name,callback){hooks.set(name,callback)}},binding);
  assert.deepEqual([...hooks.keys()],['message_received','agent_end']);
  const f=fixture();
  hooks.get('message_received')(f.input,f.hook);
  assert.equal(events.resolve(f.context).origin.message,message);
  hooks.get('agent_end')({runId:f.hook.runId},f.hook);
  assert.throws(()=>events.resolve(f.context),/event unavailable/);
});
test('a retained ingress binding loses its native event even if its tool guard still exists',async t=>{
  const f=fixture();f.events.observe(f.input,f.hook);
  t.mock.method(globalThis,'fetch',async url=>{
    if(url.endsWith('/channels/'+binding.channel))return Response.json({id:binding.channel,type:0,guild_id:binding.guild,permission_overwrites:[]});
    if(url.endsWith('/guilds/'+binding.guild))return Response.json({id:binding.guild,roles:[{id:binding.guild,permissions:'3072'}]});
    return Response.json({user:{id:sender},roles:[]});
  });
  let sent=0;
  const ingress=bindMutationIngress({context:f.context,binding,nativeEvent:f.events.resolve(f.context),
    getDiscord:()=>({token:'fixture-only'}),send:async()=>{sent++}});
  f.events.end({runId:f.hook.runId},f.hook);
  await assert.rejects(ingress.propose({operation:'player.kick',parameters:{player:'AdminFixture'}}),/event unavailable/);
  assert.equal(sent,0);
});
