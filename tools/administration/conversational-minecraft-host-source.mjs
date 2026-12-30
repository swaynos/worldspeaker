// Real gateway-host transport and native-shaped fixture messages; not genuine Discord.
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,realpathSync} from 'node:fs';
import {join,basename} from 'node:path';
import {registerRemoteConversation} from '../../companion/src/administration/remote-conversation.mjs';
import {executeConversationResult} from '../../companion/src/administration/receipt-execution.mjs';

const root=realpathSync(process.argv[2]),phase=process.argv[3];
if(!basename(root).startsWith('coordinator-')||!['prepare','reopen'].includes(phase))throw Error('Private integrated source required');
const config=JSON.parse(readFileSync(join(root,'source-config.json'),'utf8')),binding={...config,identity:root};
let reads=0,run=0,message=423456789012409000n;
globalThis.fetch=async url=>{
  reads++;
  if(url.endsWith('/channels/'+binding.channel))return Response.json({id:binding.channel,type:0,guild_id:binding.guild,permission_overwrites:[]});
  if(url.endsWith('/guilds/'+binding.guild))return Response.json({id:binding.guild,roles:[{id:binding.guild,permissions:'3072'}]});
  return Response.json({user:{id:'323456789012345678'},roles:[]});
};
const hooks=new Map();let factory;
const events=registerRemoteConversation({pluginConfig:binding,config:{channels:{discord:{token:'fixture-only'}}},
  on:(name,fn)=>hooks.set(name,fn),registerTool(value){factory=value}},{enabled:true});
function turn(content,messageId=String(++message)){
  const runId='conversational-'+phase+'-'+(++run),sessionKey=`agent:zeus:discord:channel:${binding.channel}`;
  const hook={channelId:'discord',accountId:binding.account,conversationId:binding.channel,runId,sessionKey};
  hooks.get('message_received')({senderId:'323456789012345678',messageId,content},hook);
  const context={agentId:binding.agent,agentAccountId:binding.account,messageChannel:'discord',nativeChannelId:binding.channel,
    requesterSenderId:'323456789012345678',runId,sessionKey,sessionId:'integrated-fixture-session',assertInvocationCurrent(){}};
  const tools=factory.create(context);
  return {content,messageId,async call(name,args={}){
    return (await tools.find(tool=>tool.name===name).execute('fixture-call',args)).details;
  },execute(result){return executeConversationResult(binding,{enabled:true,context,binding,events,
    getDiscord:()=>({token:'fixture-only'}),result})}};
}
const evidence=[],saved=[];
if(phase==='prepare'){
  const rule={operation:'world.gamerule.set',parameters:{rule:'minecraft:keep_inventory',value:true}};
  const proposal=await turn('Turn keep inventory on').call('worldspeaker_admin_propose_operation',rule);
  assert.equal(proposal.record.state,'awaiting_confirmation');
  const scheduled=await turn('Also schedule keep inventory').call('worldspeaker_admin_propose_schedule',
    {...rule,timing:{startAt:Date.now()+180000,repeatEveryMillis:0,maxOccurrences:1}});
  const ambiguous=turn('yes');
  assert.equal((await ambiguous.call('worldspeaker_admin_native_reply')).status,'rejected');
  const confirming=turn('confirm operation '+proposal.record.id);
  const ready=await confirming.call('worldspeaker_admin_native_reply');
  const result=await confirming.execute(ready);
  assert.equal(result.state,'verified');assert.equal(result.result.evidence.observation.savedValue,true);
  saved.push({mode:'confirmed',content:confirming.content,messageId:confirming.messageId,method:'worldspeaker_admin_native_reply',args:{}});
  await turn('cancel schedule '+scheduled.record.schedule.id).call('worldspeaker_admin_native_reply');
  assert.equal((await ambiguous.call('worldspeaker_admin_native_reply')).status,'rejected');
  evidence.push({case:'cross-namespace native consent and receipt-bound gamerule',state:'verified',savedValue:true,
    ambiguousReplyRejected:true,scheduleCancelled:true});
  for(const [mode,player,x] of [['valid','AdminFixture',8],['expired','OtherFixture',10],['lostAck','OtherFixture',14]]){
    const request=turn('Teleport '+player+' to '+x);
    const args={operation:'player.teleport',parameters:{player,dimension:'minecraft:overworld',position:{x,y:70,z:x}}};
    const prepared=await request.call('worldspeaker_admin_propose_operation',args);
    assert.equal(prepared.record.state,'requested');
    const executed=await request.execute(prepared);
    assert.equal(executed.state,mode==='valid'?'verified':'unknown');
    if(mode==='valid')assert.equal(executed.result.evidence.observation.saved.x,8);
    saved.push({mode,content:request.content,messageId:request.messageId,method:'worldspeaker_admin_propose_operation',args});
    evidence.push({case:mode,state:executed.state});
  }
  writeFileSync(join(root,'integrated-source-state.json'),JSON.stringify({saved,
    ambiguous:{content:ambiguous.content,messageId:ambiguous.messageId}}),{mode:0o600});
}else{
  const state=JSON.parse(readFileSync(join(root,'integrated-source-state.json'),'utf8'));
  for(const item of state.saved){
    const request=turn(item.content,item.messageId),prepared=await request.call(item.method,item.args);
    assert.equal(prepared.duplicate,true);
    const result=await request.execute(prepared);
    assert.equal(result.duplicate,true);
    assert.equal(result.state,['valid','confirmed'].includes(item.mode)?'verified':'unknown');
    evidence.push({case:item.mode,preparationDuplicate:true,executionDuplicate:true,state:result.state});
  }
  const ambiguous=turn(state.ambiguous.content,state.ambiguous.messageId);
  assert.equal((await ambiguous.call('worldspeaker_admin_native_reply')).status,'rejected');
}
const result={phase,actualCrossHostMinecraft:true,conversationPreparation:true,durableReceiptHandoff:true,
  genuineDiscord:false,authenticatedMinecraftClients:false,productionMutationsEnabled:false,permissionReads:reads,evidence};
writeFileSync(join(root,'source-'+phase+'-evidence.json'),JSON.stringify(result,null,2),{mode:0o600});
console.log(JSON.stringify(result,null,2));
