// gateway-host-side native-shaped fixture; no stock gateway or genuine Discord.
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,realpathSync} from 'node:fs';
import {join,basename} from 'node:path';
import {request} from 'node:https';
import {registerRemoteConversation} from '../../companion/src/administration/remote-conversation.mjs';
import {bindConversationApprover} from '../../companion/src/administration/conversation-admission.mjs';
import {invokeConversationAdmission} from '../../companion/src/administration/client.mjs';

const root=realpathSync(process.argv[2]),phase=process.argv[3];
if(!basename(root).startsWith('coordinator-')||!['prepare','reopen'].includes(phase))throw Error('Private source fixture required');
const config=JSON.parse(readFileSync(join(root,'source-config.json'),'utf8'));
const binding={...config,identity:root},sender='323456789012345678';
let posting=true,reads=0,message=423456789012379000n,run=0;
globalThis.fetch=async url=>{
  reads++;
  if(url.endsWith('/channels/'+binding.channel))return Response.json({id:binding.channel,type:0,guild_id:binding.guild,permission_overwrites:[]});
  if(url.endsWith('/guilds/'+binding.guild))return Response.json({id:binding.guild,roles:[{id:binding.guild,permissions:posting?'3072':'1024'}]});
  return Response.json({user:{id:sender},roles:[]});
};
const hooks=new Map();let factory;
const trace=[];
const saveTrace=()=>writeFileSync(join(root,'source-'+phase+'-trace.json'),JSON.stringify(trace),{mode:0o600});
const events=registerRemoteConversation({pluginConfig:binding,config:{channels:{discord:{token:'fixture-only'}}},
  on:(name,fn)=>hooks.set(name,fn),registerTool(value){factory=value}},{enabled:true,
  async invoke(config,{approver,...rest}){
    const observed={...approver,async grant(challenge,signal){
      trace.push({stage:'challenge',budgetMillis:challenge.budgetMillis});saveTrace();
      try{
        const grant=await approver.grant(challenge,signal);
        trace.push({stage:'grant',validForMillis:grant.validForMillis});saveTrace();return grant;
      }catch{trace.push({stage:'grant_refused'});saveTrace();throw Error('Fixture grant refused')}
    }};
    try{
      const result=await invokeConversationAdmission(config,{...rest,approver:observed});
      trace.push({stage:'result',status:result.status});saveTrace();return result;
    }catch{trace.push({stage:'outcome_unavailable'});saveTrace();throw Error('Fixture outcome unavailable')}
  }});
function turn(content,messageId=String(++message)){
  const runId='cross-host-'+phase+'-'+(++run),sessionKey=`agent:zeus:discord:channel:${binding.channel}`;
  const input={senderId:sender,messageId,content},hook={channelId:'discord',accountId:binding.account,
    conversationId:binding.channel,runId,sessionKey};
  hooks.get('message_received')(input,hook);
  const context={agentId:binding.agent,agentAccountId:binding.account,messageChannel:'discord',nativeChannelId:binding.channel,
    requesterSenderId:sender,runId,sessionKey,sessionId:'cross-host-session',assertInvocationCurrent(){}};
  const tools=factory.create(context);
  return {messageId,content,context,async call(name,args={}){
    return (await tools.find(tool=>tool.name===name).execute('fixture-call',args)).details;
  }};
}
const plan={operation:'world.gamerule.set',parameters:{rule:'minecraft:keep_inventory',value:true}};
const evidence=[];
if(phase==='prepare'){
  const immediate=await turn('Change keep inventory now').call('worldspeaker_admin_propose_operation',plan);
  const args={...plan,timing:{startAt:Date.now()+180000,repeatEveryMillis:0,maxOccurrences:1}};
  const requesting=turn('Schedule keep inventory'),schedule=await requesting.call('worldspeaker_admin_propose_schedule',args);
  assert.equal(schedule.status,'recorded');assert.equal(schedule.record.schedule.state,'awaiting_confirmation');
  const ambiguous=turn('yes');
  assert.equal((await ambiguous.call('worldspeaker_admin_native_reply')).status,'rejected');
  const confirming=turn('confirm schedule '+schedule.record.schedule.id);
  const confirmed=await confirming.call('worldspeaker_admin_native_reply');
  assert.equal(confirmed.record.state,'active');
  assert.equal((await ambiguous.call('worldspeaker_admin_native_reply')).status,'rejected');
  const forged=turn('Schedule another');
  const approver=bindConversationApprover({context:forged.context,binding,events,getDiscord:()=>({token:'fixture-only'}),
    action:'propose_schedule',payload:{...plan,timing:{...args.timing,startAt:args.timing.startAt+1000}}});
  await assert.rejects(invokeConversationAdmission(binding,{approver:{
    ...approver,
    async grant(challenge,signal){
      return {...await approver.grant(challenge,signal),challengeId:'b'.repeat(64)};
    }
  }}));
  const ca=readFileSync(join(root,'ca.pem')),cert=readFileSync(join(root,'other.pem')),key=readFileSync(join(root,'other.key'));
  const denied=await new Promise((resolve,reject)=>{
    const req=request(binding.endpoint+'/conversation',{method:'POST',ca,cert,key,agent:false,signal:AbortSignal.timeout(10000),
      headers:{'content-type':'application/x-ndjson'}},res=>{res.resume();res.on('end',()=>resolve(res.statusCode))});
    req.on('error',reject);req.end(JSON.stringify(approver.start)+'\n');
  });
  assert.equal(denied,403);
  writeFileSync(join(root,'source-state.json'),JSON.stringify({immediate:immediate.record.id,schedule:schedule.record.schedule.id,
    args,request:{messageId:requesting.messageId,content:requesting.content},
    confirmation:{messageId:confirming.messageId,content:confirming.content},
    ambiguous:{messageId:ambiguous.messageId,content:ambiguous.content},nextMessage:String(message+100n)}),{mode:0o600});
  evidence.push({case:'gateway-host native-shaped calls to server-host pinned mTLS coordinator',scheduleState:'active',
    ambiguousRepliesRejected:true,alteredGrantRejected:true,foreignCertificateStatus:denied,permissionReads:reads});
}else{
  const state=JSON.parse(readFileSync(join(root,'source-state.json'),'utf8'));message=BigInt(state.nextMessage);
  const replay=turn(state.request.content,state.request.messageId);
  assert.equal((await replay.call('worldspeaker_admin_propose_schedule',state.args)).duplicate,true);
  const confirming=turn(state.confirmation.content,state.confirmation.messageId);
  assert.equal((await confirming.call('worldspeaker_admin_native_reply')).duplicate,true);
  const ambiguous=turn(state.ambiguous.content,state.ambiguous.messageId);
  assert.equal((await ambiguous.call('worldspeaker_admin_native_reply')).status,'rejected');
  posting=false;
  await assert.rejects(turn('cancel schedule '+state.schedule).call('worldspeaker_admin_native_reply'));
  posting=true;
  const cancelled=await turn('cancel schedule '+state.schedule).call('worldspeaker_admin_native_reply');
  assert.equal(cancelled.record.state,'cancelled');
  const immediate=await turn('cancel operation '+state.immediate).call('worldspeaker_admin_native_reply');
  assert.equal(immediate.record.state,'cancelled');
  evidence.push({case:'both hosts reopen after backend service restart',proposalDuplicate:true,confirmationDuplicate:true,
    ambiguousReplyStillRejected:true,revokedRequesterDenied:true,explicitCancellationsVerified:true});
}
const result={sourceHost:'gateway-host',backendHost:'server-host',genuineDiscord:false,productionMutationsEnabled:false,evidence};
writeFileSync(join(root,'source-'+phase+'-evidence.json'),JSON.stringify(result,null,2),{mode:0o600});
console.log(JSON.stringify(result,null,2));
