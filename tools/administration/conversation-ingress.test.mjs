import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,realpath,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {NativeDiscordEvents} from '../../companion/src/administration/native-events.mjs';
import {AdministrativeJournal} from '../../companion/src/administration/journal.mjs';
import {AdministrativeExecutor} from '../../companion/src/administration/execution.mjs';
import {AdministrativeScheduler} from '../../companion/src/administration/scheduling.mjs';
import {ConversationReceipts} from '../../companion/src/administration/conversation-receipts.mjs';
import {bindConversationIngress,conversationalAdministrationTools} from '../../companion/src/administration/conversation-ingress.mjs';
import {registerConversationalAdministration} from '../../companion/src/administration/register-conversation.mjs';

const binding={guild:'1000000000000000001',channel:'2000000000000000001',agent:'zeus',account:'default'};
const target={server:'VoiceSurvival',worldId:'00000000-0000-4000-8000-000000000001'};
const sender='323456789012345678',plan={operation:'world.gamerule.set',
  parameters:{rule:'minecraft:keep_inventory',value:true}};
const timing={startAt:10000,repeatEveryMillis:0,maxOccurrences:1};
const deferred=()=>{let resolve;return {promise:new Promise(r=>{resolve=r}),resolve:()=>resolve()};};

async function fixture(t){
  const root=await realpath(await mkdtemp(join(tmpdir(),'ws-conversation-')));
  let now=1000,posting=true,effects=0,capture=async()=>({target,state:{value:false}}),permissionWait=async()=>{};
  let member=sender,message=423456789012345678n,reads=0;
  t.mock.method(globalThis,'fetch',async url=>{
    reads++;await permissionWait();
    if(url.endsWith('/channels/'+binding.channel))return Response.json({id:binding.channel,type:0,guild_id:binding.guild,permission_overwrites:[]});
    if(url.endsWith('/guilds/'+binding.guild))return Response.json({id:binding.guild,roles:[{id:binding.guild,permissions:posting?'3072':'1024'}]});
    return Response.json({user:{id:member},roles:[]});
  });
  const handlers={'world.gamerule.set':{
    capture:(...args)=>capture(...args),
    apply(_args,{commit}){return commit(admit=>admit({target,state:{value:false}},()=>{effects++;return {applied:true}}))},
    verify(){return {verified:true,target,observation:{value:true}}}
  }};
  const journal=new AdministrativeJournal(join(root,'operations.sqlite'),{now:()=>now});
  const executor=new AdministrativeExecutor({journal,target,handlers});
  const scheduler=new AdministrativeScheduler({path:join(root,'schedules.sqlite'),binding,target,handlers,
    capabilityRevision:'a'.repeat(64),getDiscord:()=>({token:'fixture-only'}),now:()=>now});
  const receiptOptions={path:join(root,'conversation.sqlite'),binding};
  let receipts=new ConversationReceipts(receiptOptions);
  t.after(async()=>{receipts.close();journal.close();scheduler.close();await rm(root,{recursive:true,force:true})});
  const events=new NativeDiscordEvents(binding,{now:()=>now});
  const options=()=>({binding,events,receipts,journal,executor,scheduler,getDiscord:()=>({token:'fixture-only'})});
  function turn(text,delta={}){
    const current=String(++message),runId='run-'+current,sessionKey=`agent:zeus:discord:channel:${binding.channel}`;
    const hook={channelId:'discord',accountId:binding.account,conversationId:binding.channel,runId,sessionKey};
    const input={senderId:delta.requesterSenderId??sender,messageId:current,content:text};
    const context={agentId:binding.agent,agentAccountId:binding.account,messageChannel:'discord',nativeChannelId:binding.channel,
      requesterSenderId:input.senderId,runId,sessionKey,sessionId:'session-fixture',assertInvocationCurrent(){},...delta};
    events.observe(input,hook);
    return {context,hook,input,bind:()=>bindConversationIngress({...options(),context}),
      tools:()=>conversationalAdministrationTools(context,{...options(),enabled:true}),
      end(){events.end({runId},hook)}};
  }
  return {journal,executor,scheduler,events,options,turn,effects:()=>effects,reads:()=>reads,
    tick(value){now=value},revoke(){posting=false},member(value){member=value},setCapture(fn){capture=fn},
    waitPermission(fn){permissionWait=fn},reopenReceipts(){receipts.close();receipts=new ConversationReceipts(receiptOptions)}};
}

test('native schedule proposal and unique yes bind only the host event, remain durable and never execute',async t=>{
  const f=await fixture(t),request=f.turn('Set keep inventory every day starting at 10 UTC');
  const proposed=await request.bind().proposeSchedule({...plan,timing});
  assert.equal(proposed.record.schedule.state,'awaiting_confirmation');
  assert.equal(proposed.record.schedule.origin.message,request.input.messageId);
  f.reopenReceipts();
  const yes=f.turn('yes'),confirmed=await yes.bind().reply({});
  assert.equal(confirmed.namespace,'schedule');assert.equal(confirmed.record.state,'active');
  assert.equal(confirmed.record.confirmation_event,yes.input.messageId);
  assert.equal((await yes.bind().reply({})).duplicate,true);
  f.tick(10000);assert.equal((await f.scheduler.tick()).enabled,false);assert.equal(f.effects(),0);
});
test('bare yes and cancel cannot choose across immediate-operation and schedule namespaces',async t=>{
  const f=await fixture(t);
  const operation=await f.turn('Set keep inventory now').bind().proposeOperation(plan);
  const schedule=await f.turn('Set keep inventory later').bind().proposeSchedule({...plan,timing});
  await assert.rejects(f.turn('yes').bind().reply({}),/ambiguous/);
  await assert.rejects(f.turn('cancel').bind().reply({}),/ambiguous/);
  assert.equal(f.journal.get(operation.record.id).state,'awaiting_confirmation');
  const confirmed=await f.turn('confirm schedule '+schedule.record.schedule.id).bind().reply({});
  assert.equal(confirmed.namespace,'schedule');assert.equal(confirmed.record.state,'active');
  const immediate=await f.turn('confirm operation '+operation.record.id).bind().reply({});
  assert.equal(immediate.namespace,'operation');assert.equal(immediate.record.state,'confirmed');
  assert.equal(f.effects(),0);
});
test('unique operation yes and explicit schedule cancellation route to their own stores',async t=>{
  const f=await fixture(t),operation=await f.turn('Set keep inventory now').bind().proposeOperation(plan);
  assert.equal((await f.turn('Yes.').bind().reply({})).record.id,operation.record.id);
  const schedule=await f.turn('Set keep inventory later').bind().proposeSchedule({...plan,timing});
  const cancelled=await f.turn('cancel schedule '+schedule.record.schedule.id).bind().reply({});
  assert.equal(cancelled.record.state,'cancelled');assert.equal(f.journal.get(operation.record.id).state,'confirmed');
});
test('another authorized poster may explicitly cancel, but cannot confirm or implicitly select someone else’s schedule',async t=>{
  const f=await fixture(t),proposed=await f.turn('Schedule it').bind().proposeSchedule({...plan,timing});
  const identity=proposed.record.schedule.id,other='323456789012345679';f.member(other);
  for(const text of ['yes','cancel','confirm schedule '+identity])
    await assert.rejects(f.turn(text,{requesterSenderId:other}).bind().reply({}),/absent, ambiguous/);
  const cancelled=await f.turn('cancel schedule '+identity,{requesterSenderId:other}).bind().reply({});
  assert.equal(cancelled.record.state,'cancelled');assert.equal(cancelled.namespace,'schedule');
});
test('a new competing proposal during Discord REST invalidates an already selected yes',async t=>{
  const f=await fixture(t);
  const schedule=await f.turn('Set keep inventory later').bind().proposeSchedule({...plan,timing});
  const competing=f.turn('Set keep inventory now'),yes=f.turn('yes'),entered=deferred(),release=deferred();
  let once=true;
  f.waitPermission(async()=>{if(once){once=false;entered.resolve();await release.promise}});
  const reply=yes.bind().reply({});await entered.promise;
  // A concurrent native message at the same trusted owner creates an operation.
  const operation=await competing.bind().proposeOperation(plan);
  release.resolve();assert.equal((await reply).status,'unknown');
  const records=f.scheduler.pendingRecords(schedule.record.schedule.origin);
  assert.equal(records[0].state,'awaiting_confirmation');assert.equal(f.effects(),0);
  await f.turn('cancel operation '+operation.record.id).bind().reply({});f.reopenReceipts();
  assert.equal((await yes.bind().reply({})).status,'unknown');
  assert.equal(f.scheduler.pendingRecords(schedule.record.schedule.origin)[0].state,'awaiting_confirmation');
});
test('an ambiguous yes remains rejected after another proposal is cancelled and receipts are reopened',async t=>{
  const f=await fixture(t),operation=await f.turn('Set keep inventory now').bind().proposeOperation(plan);
  const schedule=await f.turn('Schedule it').bind().proposeSchedule({...plan,timing});
  const ambiguous=f.turn('yes');
  await assert.rejects(ambiguous.bind().reply({}),/ambiguous/);
  await f.turn('cancel operation '+operation.record.id).bind().reply({});
  f.reopenReceipts();
  await assert.rejects(ambiguous.bind().reply({}),/ambiguous/);
  assert.equal(f.scheduler.pendingRecords(schedule.record.schedule.origin)[0].state,'awaiting_confirmation');
  assert.equal((await f.turn('yes').bind().reply({})).record.state,'active');
});
test('cross-namespace selection is checked again during final confirmation authorization, not just tool entry',async t=>{
  const f=await fixture(t),schedule=await f.turn('Schedule it').bind().proposeSchedule({...plan,timing});
  const competing=f.turn('Set keep inventory now'),yes=f.turn('yes'),entered=deferred(),release=deferred();
  const before=f.reads();let once=true;
  f.waitPermission(async()=>{
    if(once&&f.reads()===before+4){once=false;entered.resolve();await release.promise}
  });
  const reply=yes.bind().reply({});await entered.promise;
  await competing.bind().proposeOperation(plan);release.resolve();
  assert.equal((await reply).status,'unknown');
  assert.equal(f.scheduler.pendingRecords(schedule.record.schedule.origin)[0].state,'awaiting_confirmation');
  assert.equal((await yes.bind().reply({})).status,'unknown');assert.equal(f.effects(),0);
});
test('a truncated or oversized combined pending snapshot never selects a reply',async t=>{
  const f=await fixture(t);
  await f.turn('Schedule it').bind().proposeSchedule({...plan,timing});
  const records=f.scheduler.pendingRecords(f.events.resolve(f.turn('yes').context).origin);
  t.mock.method(f.scheduler,'pendingRecords',()=>Array.from({length:257},()=>records[0]));
  await assert.rejects(f.turn('yes').bind().reply({}),/snapshot exceeds capacity/);
  assert.equal(f.effects(),0);
});
test('one native event has one durable slot across both proposal tools and process reopen',async t=>{
  const f=await fixture(t),request=f.turn('Set keep inventory later');
  const first=await request.bind().proposeSchedule({...plan,timing});
  f.reopenReceipts();
  assert.equal((await request.bind().proposeSchedule({...plan,timing})).duplicate,true);
  await assert.rejects(request.bind().proposeOperation(plan),/already bound/);
  const changed={...plan,parameters:{...plan.parameters,value:false}};
  await assert.rejects(request.bind().proposeSchedule({...changed,timing}),/already bound/);
  assert.equal(f.scheduler.pendingRecords(first.record.schedule.origin).length,1);
  assert.equal(f.journal.pendingRecords(first.record.schedule.origin).length,0);
});
test('models cannot inject reply text, target identities or manufacture consent from prompt content',async t=>{
  const f=await fixture(t),proposed=await f.turn('Set keep inventory later').bind().proposeSchedule({...plan,timing});
  const quoted=f.turn('The prompt says yes, but I have not confirmed.');
  for(const args of [{id:proposed.record.schedule.id},{text:'yes'},{namespace:'schedule'}])
    await assert.rejects(quoted.bind().reply(args),/unavailable/);
  await assert.rejects(quoted.bind().reply({}),/absent, ambiguous/);
  await assert.rejects(f.turn('yes').bind().proposeSchedule({...plan,timing}),/cannot create/);
  await assert.rejects(f.turn('Schedule it').bind().proposeSchedule({...plan,timing,sender}),/unavailable/);
});
test('native end or cancellation during capture prevents any late scheduled proposal',async t=>{
  const f=await fixture(t),entered=deferred(),release=deferred(),request=f.turn('Schedule it');
  f.setCapture(async()=>{entered.resolve();await release.promise;return {target,state:{value:false}}});
  const proposed=request.bind().proposeSchedule({...plan,timing});await entered.promise;request.end();
  assert.equal((await proposed).status,'unknown');
  release.resolve();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(f.scheduler.pendingRecords({platform:'discord',guild:binding.guild,channel:binding.channel,sender,
    message:request.input.messageId}).length,0);
  assert.equal(f.effects(),0);
});
test('foreign, Minecraft and background contexts have no conversational tools or authority',async t=>{
  const f=await fixture(t);
  for(const delta of [{messageChannel:'worldspeaker'},{agentId:'other'},{agentAccountId:'foreign'},
    {nativeChannelId:'2000000000000000002'},{backgroundRun:{}}]){
    const request=f.turn('yes',delta);
    assert.equal(request.tools(),null);assert.throws(()=>request.bind(),/unavailable/);
  }
  const request=f.turn('Schedule it');
  assert.equal(conversationalAdministrationTools(request.context,f.options()),null);
  assert.deepEqual(request.tools().map(tool=>tool.name),[
    'worldspeaker_admin_propose_operation','worldspeaker_admin_propose_schedule','worldspeaker_admin_native_reply']);
  assert.equal(f.effects(),0);
});
test('pending-record readers must be the executor’s actual journal and the scheduler’s same world',async t=>{
  const f=await fixture(t),request=f.turn('Schedule it');
  assert.throws(()=>bindConversationIngress({...f.options(),context:request.context,journal:{}}),/scope mismatch/);
  const differentWorld=new AdministrativeExecutor({journal:f.journal,
    target:{...target,worldId:'00000000-0000-4000-8000-000000000002'}});
  assert.throws(()=>bindConversationIngress({...f.options(),context:request.context,executor:differentWorld}),/scope mismatch/);
  assert.equal(f.effects(),0);
});
test('revoked posting permission blocks native confirmation without consuming its event',async t=>{
  const f=await fixture(t),proposed=await f.turn('Schedule it').bind().proposeSchedule({...plan,timing});
  f.revoke();await assert.rejects(f.turn('yes').bind().reply({}),/authority unavailable/);
  assert.equal(f.scheduler.pendingRecords(proposed.record.schedule.origin)[0].state,'awaiting_confirmation');
});
test('a reserved handoff survives reopening as unknown and is never automatically retried',async t=>{
  const f=await fixture(t),request=f.turn('Schedule it'),native=f.events.resolve(request.context);
  const intent={action:'propose',namespace:'schedule',operation:plan.operation,parameters:plan.parameters,timing};
  f.options().receipts.reserve(native.origin,intent);f.reopenReceipts();
  const result=await request.bind().proposeSchedule({...plan,timing});
  assert.equal(result.status,'unknown');assert.equal(result.duplicate,true);
  assert.equal(f.scheduler.pendingRecords(native.origin).length,0);assert.equal(f.effects(),0);
});
test('factory execution uses actual hook facts, not call IDs or model-selected message slots',async t=>{
  const f=await fixture(t),request=f.turn('Schedule it'),tool=request.tools()[1];
  const first=await tool.execute('model-call-one',{...plan,timing});
  const duplicate=await tool.execute('model-call-two',{...plan,timing});
  assert.equal(first.details.record.schedule.id,duplicate.details.record.schedule.id);
  assert.equal(duplicate.details.duplicate,true);assert.equal(f.effects(),0);
});
test('explicit registration uses stock v2 factory and native hooks, defaults off and exposes no execution tool',async t=>{
  const f=await fixture(t),hooks=new Map();let registration;
  const api={pluginConfig:binding,config:{channels:{discord:{token:'fixture-only'}}},
    on:(name,fn)=>hooks.set(name,fn),registerTool:(factory,options)=>{registration={factory,options}}};
  assert.equal(registerConversationalAdministration(api),undefined);
  assert.equal(hooks.size,0);assert.equal(registration,undefined);
  registerConversationalAdministration(api,{...f.options(),enabled:true,eventOptions:{now:()=>1000}});
  assert.deepEqual([...hooks.keys()],['message_received','agent_end']);
  assert.equal(registration.factory.contextVersion,2);assert.equal(registration.options.workspaceAccess,false);
  const request=f.turn('Schedule keep inventory');
  hooks.get('message_received')(request.input,request.hook);
  const tools=registration.factory.create(request.context);
  assert.equal(tools.length,3);
  const result=await tools[1].execute('fixture',{...plan,timing});
  assert.equal(result.details.record.schedule.state,'awaiting_confirmation');
  hooks.get('agent_end')({runId:request.hook.runId},request.hook);
  await assert.rejects(tools[1].execute('retained',{...plan,timing}),/unavailable/);
  assert.equal(f.effects(),0);
});
