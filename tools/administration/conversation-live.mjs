// Native-shaped hooks and synthetic Discord REST; real isolated Minecraft.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {createHash,randomBytes} from 'node:crypto';
import {setTimeout} from 'node:timers/promises';
import {AdministrativeJournal} from '../../companion/src/administration/journal.mjs';
import {AdministrativeExecutor} from '../../companion/src/administration/execution.mjs';
import {AdministrativeScheduler} from '../../companion/src/administration/scheduling.mjs';
import {ConversationReceipts} from '../../companion/src/administration/conversation-receipts.mjs';
import {registerConversationalAdministration} from '../../companion/src/administration/register-conversation.mjs';
import {createGameruleHandlers} from '../../companion/src/administration/gamerule-handler.mjs';
import {dockerWorldMutationTransport} from '../../companion/src/administration/whitelist-handler.mjs';

const root=process.env.WS_WHITELIST_FIXTURE,container=process.env.WS_WHITELIST_CONTAINER;
if(!root||!/^WorldspeakerWhitelistFixture-[0-9a-f]{12}$/.test(container??''))throw Error('Disposable conversational fixture required');
const binding={guild:'1000000000000000001',channel:'2000000000000000001',agent:'zeus',account:'default'};
const target={server:'VoiceSurvival',worldId:process.env.WS_WHITELIST_WORLD},sender='323456789012345678';
let member=sender,posting=true,dispatches=0,message=423456789012369000n;
const originalFetch=globalThis.fetch;
globalThis.fetch=async url=>{
  if(url.endsWith('/channels/'+binding.channel))return Response.json({id:binding.channel,type:0,guild_id:binding.guild,permission_overwrites:[]});
  if(url.endsWith('/guilds/'+binding.guild))return Response.json({id:binding.guild,roles:[{id:binding.guild,permissions:posting?'3072':'1024'}]});
  return Response.json({user:{id:member},roles:[]});
};
const direct=dockerWorldMutationTransport(container),transport=(action,request)=>{
  if(action==='apply')dispatches++;
  return direct(action,request);
};
const handlers=createGameruleHandlers({target,transport}),journal=new AdministrativeJournal(join(root,'conversation-operations.sqlite'));
const executor=new AdministrativeExecutor({journal,target,handlers});
const options={path:join(root,'conversation-schedules.sqlite'),binding,target,handlers,enabled:true,
  capabilityRevision:createHash('sha256').update(readFileSync(join(root,'conversation-live.mjs')))
    .update(readFileSync(join(root,'whitelist-administration.jar'))).digest('hex'),
  getDiscord:()=>({token:'fixture-only'})};
let scheduler=new AdministrativeScheduler(options),receipts=new ConversationReceipts({path:join(root,'conversation-receipts.sqlite'),binding});
let hooks,factory;
function register(){
  hooks=new Map();
  registerConversationalAdministration({pluginConfig:binding,config:{channels:{discord:{token:'fixture-only'}}},
    on:(name,fn)=>hooks.set(name,fn),registerTool(value){factory=value}},
  {enabled:true,receipts,journal,executor,scheduler});
}
function turn(text,who=sender){
  const messageId=String(++message),runId='fixture-'+messageId,sessionKey=`agent:zeus:discord:channel:${binding.channel}`;
  const hook={channelId:'discord',accountId:binding.account,conversationId:binding.channel,runId,sessionKey};
  hooks.get('message_received')({content:text,senderId:who,messageId},hook);
  const context={agentId:binding.agent,agentAccountId:binding.account,messageChannel:'discord',nativeChannelId:binding.channel,
    requesterSenderId:who,runId,sessionKey,sessionId:'fixture-session',assertInvocationCurrent(){}};
  const tools=factory.create(context);
  return {messageId,async call(name,args={}){
    return (await tools.find(tool=>tool.name===name).execute('fixture-call',args)).details;
  },end(){hooks.get('agent_end')({runId},hook)}};
}
const inspect=()=>direct('inspect',{version:1,nonce:randomBytes(16).toString('hex'),target,operation:'world.gamerule.set',
  arguments:{rule:'minecraft:keep_inventory',value:true}});
const evidence=[];
try{
  register();
  const baseline=inspect().snapshot.state.value,plan={operation:'world.gamerule.set',
    parameters:{rule:'minecraft:keep_inventory',value:!baseline}};
  const immediate=await turn('Change keep inventory now').call('worldspeaker_admin_propose_operation',plan);
  assert.equal(immediate.record.state,'awaiting_confirmation');
  const startAt=Date.now()+5000;
  const requesting=turn('Change keep inventory at the specified UTC time');
  const scheduled=await requesting.call('worldspeaker_admin_propose_schedule',
    {...plan,timing:{startAt,repeatEveryMillis:0,maxOccurrences:1}});
  assert.equal(scheduled.record.schedule.state,'awaiting_confirmation');
  const ambiguous=turn('yes');
  await assert.rejects(ambiguous.call('worldspeaker_admin_native_reply'),/ambiguous/);
  await assert.rejects(turn('cancel').call('worldspeaker_admin_native_reply'),/ambiguous/);
  assert.equal(dispatches,0);
  evidence.push({case:'bare yes and cancel with both namespaces pending',rejected:true,dispatches:0});
  const confirming=turn('confirm schedule '+scheduled.record.schedule.id);
  const confirmed=await confirming.call('worldspeaker_admin_native_reply');
  assert.equal(confirmed.record.state,'active');assert.equal(confirmed.record.confirmation_event,confirming.messageId);
  assert.equal(journal.get(immediate.record.id).state,'awaiting_confirmation');
  assert.equal((await confirming.call('worldspeaker_admin_native_reply')).duplicate,true);
  await assert.rejects(ambiguous.call('worldspeaker_admin_native_reply'),/ambiguous/);
  assert.equal(journal.get(immediate.record.id).state,'awaiting_confirmation');
  evidence.push({case:'rejected ambiguous yes cannot retarget the remaining immediate proposal',rejected:true,additionalDispatches:0});
  requesting.end();confirming.end();
  scheduler.close();receipts.close();
  scheduler=new AdministrativeScheduler(options);
  receipts=new ConversationReceipts({path:join(root,'conversation-receipts.sqlite'),binding});
  register();
  await setTimeout(Math.max(0,startAt-Date.now()));
  const executed=(await scheduler.tick()).results[0];
  assert.equal(executed.state,'verified');assert.equal(dispatches,1);
  const observed=inspect().snapshot.state;
  assert.equal(observed.value,!baseline);assert.equal(observed.savedValue,!baseline);assert.equal(observed.persisted,true);
  assert.equal(JSON.parse(readFileSync(join(root,'state',executed.id+'.json'),'utf8')).state,'verified');
  assert.deepEqual((await scheduler.tick()).results,[]);assert.equal(dispatches,1);
  evidence.push({case:'native-selected schedule after source run end and store reopen',state:executed.state,
    nativeConfirmationEvent:confirmed.record.confirmation_event,occurrenceId:executed.id,
    savedAndLiveValue:observed.value,serverLedgerState:'verified',dispatches:1,replayDispatches:0,
    immediateOperationState:journal.get(immediate.record.id).state});
  const cancelledImmediate=await turn('cancel operation '+immediate.record.id).call('worldspeaker_admin_native_reply');
  assert.equal(cancelledImmediate.record.state,'cancelled');
  evidence.push({case:'explicit immediate cancellation after scheduled execution',state:'cancelled',additionalDispatches:0});

  const futureAt=Date.now()+2500;
  const future=await turn('Schedule another keep inventory change').call('worldspeaker_admin_propose_schedule',
    {...plan,timing:{startAt:futureAt,repeatEveryMillis:0,maxOccurrences:1}});
  member='323456789012345679';
  const cancelled=await turn('cancel schedule '+future.record.schedule.id,member).call('worldspeaker_admin_native_reply');
  assert.equal(cancelled.record.state,'cancelled');
  member=sender;
  await setTimeout(Math.max(0,futureAt-Date.now()));
  assert.deepEqual((await scheduler.tick()).results,[]);assert.equal(dispatches,1);
  evidence.push({case:'second permitted fixture human cancels by exact schedule ID',state:'cancelled',additionalDispatches:0,
    genuineSecondHuman:false});
  console.log(JSON.stringify({method:'actual isolated Minecraft via native-shaped hook/factory/receipt/schedule path',
    genuineDiscord:false,productionMutationsEnabled:false,evidence},null,2));
}finally{
  globalThis.fetch=originalFetch;receipts.close();scheduler.close();journal.close();
}
