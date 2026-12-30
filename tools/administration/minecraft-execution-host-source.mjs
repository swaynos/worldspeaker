// gateway-host -> server-host -> actual isolated Minecraft; fixture native/human facts.
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,realpathSync} from 'node:fs';
import {join,basename} from 'node:path';
import {NativeDiscordEvents} from '../../companion/src/administration/native-events.mjs';
import {bindExecutionApprover} from '../../companion/src/administration/execution-admission.mjs';
import {invokeExecutionAdmission} from '../../companion/src/administration/client.mjs';

const root=realpathSync(process.argv[2]),phase=process.argv[3];
if(!basename(root).startsWith('coordinator-')||!['prepare','reopen'].includes(phase))throw Error('Private combined source fixture required');
const config=JSON.parse(readFileSync(join(root,'source-config.json'),'utf8')),binding={...config,identity:root};
let reads=0,run=0;
globalThis.fetch=async url=>{
  reads++;
  if(url.endsWith('/channels/'+binding.channel))return Response.json({id:binding.channel,type:0,guild_id:binding.guild,permission_overwrites:[]});
  if(url.endsWith('/guilds/'+binding.guild))return Response.json({id:binding.guild,roles:[{id:binding.guild,permissions:'3072'}]});
  return Response.json({user:{id:'323456789012345678'},roles:[]});
};
const events=new NativeDiscordEvents(binding),evidence=[];
for(const {mode,record} of config.plans){
  const runId='combined-'+phase+'-'+(++run),sessionKey=`agent:zeus:discord:channel:${binding.channel}`,
    messageId=record.confirmationEvent??record.origin.message;
  events.observe({senderId:record.origin.sender,messageId,
    content:record.confirmationEvent?'confirm operation '+record.id:'Teleport the named fixture player'},
  {channelId:'discord',accountId:binding.account,conversationId:binding.channel,runId,sessionKey});
  const context={agentId:binding.agent,agentAccountId:binding.account,messageChannel:'discord',nativeChannelId:binding.channel,
    requesterSenderId:record.origin.sender,runId,sessionKey,sessionId:'combined-fixture-session',assertInvocationCurrent(){}};
  const nativeEvent=events.resolve(context,{pendingRecords:record.confirmationEvent?
    [{...record,state:'awaiting_confirmation',expires:Date.now()+60000}]:[]});
  const approver=bindExecutionApprover({context,binding,nativeEvent,getDiscord:()=>({token:'fixture-only'}),record});
  const result=await invokeExecutionAdmission(binding,{approver});
  const expected=['expired','lostAck'].includes(mode)?'unknown':'verified';
  assert.equal(result.state,expected);
  if(phase==='reopen')assert.equal(result.duplicate,true);
  if(mode==='valid'){
    assert.equal(result.result.evidence.observation.live.x,8);
    assert.equal(result.result.evidence.observation.saved.x,8);
  }
  if(mode==='confirmed')assert.equal(result.result.evidence.observation.savedValue,true);
  evidence.push({case:mode,state:result.state,duplicate:result.duplicate===true});
}
const result={phase,sourceHost:'gateway-host',backendHost:'server-host',actualIsolatedMinecraft:true,
  genuineDiscord:false,authenticatedMinecraftClients:false,productionMutationsEnabled:false,permissionReads:reads,evidence};
writeFileSync(join(root,'source-'+phase+'-evidence.json'),JSON.stringify(result,null,2),{mode:0o600});
console.log(JSON.stringify(result,null,2));
