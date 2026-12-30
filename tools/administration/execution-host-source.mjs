// Actual gateway-host host; native-shaped test identities and fixture Discord REST.
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,realpathSync} from 'node:fs';
import {join,basename} from 'node:path';
import {setTimeout} from 'node:timers/promises';
import {NativeDiscordEvents} from '../../companion/src/administration/native-events.mjs';
import {bindExecutionApprover} from '../../companion/src/administration/execution-admission.mjs';
import {invokeExecutionAdmission} from '../../companion/src/administration/client.mjs';

const root=realpathSync(process.argv[2]),phase=process.argv[3];
if(!basename(root).startsWith('coordinator-')||!['prepare','reopen'].includes(phase))throw Error('Private execution source required');
const config=JSON.parse(readFileSync(join(root,'source-config.json'),'utf8')),binding={...config,identity:root};
let posting=true,reads=0,run=0;
globalThis.fetch=async url=>{
  reads++;
  if(url.endsWith('/channels/'+binding.channel))return Response.json({id:binding.channel,type:0,guild_id:binding.guild,permission_overwrites:[]});
  if(url.endsWith('/guilds/'+binding.guild))return Response.json({id:binding.guild,roles:[{id:binding.guild,permissions:posting?'3072':'1024'}]});
  return Response.json({user:{id:'323456789012345678'},roles:[]});
};
const events=new NativeDiscordEvents(binding);
function approve(record){
  const runId='execution-host-'+phase+'-'+(++run),sessionKey=`agent:zeus:discord:channel:${binding.channel}`,
    message=record.confirmationEvent??record.origin.message;
  const hook={channelId:'discord',accountId:binding.account,conversationId:binding.channel,runId,sessionKey};
  events.observe({senderId:record.origin.sender,messageId:message,
    content:record.confirmationEvent?'confirm operation '+record.id:'Teleport the named fixture player'},hook);
  const context={agentId:binding.agent,agentAccountId:binding.account,messageChannel:'discord',nativeChannelId:binding.channel,
    requesterSenderId:record.origin.sender,runId,sessionKey,sessionId:'execution-fixture-session',assertInvocationCurrent(){}};
  const nativeEvent=events.resolve(context,{pendingRecords:record.confirmationEvent?
    [{...record,state:'awaiting_confirmation',expires:Date.now()+60000}]:[]});
  return bindExecutionApprover({context,binding,nativeEvent,getDiscord:()=>({token:'fixture-only'}),record});
}
const evidence=[];
for(const {mode,record} of config.plans){
  if(phase==='reopen'&&!['valid','expire','rollback','confirmed'].includes(mode))continue;
  const approver=approve(record);
  if(phase==='prepare'&&mode==='revoked')posting=false;
  if(phase==='prepare'&&mode==='lateGrant'){
    const delayed={...approver,async grant(challenge,signal){
      const response=await approver.grant(challenge,signal);await setTimeout(1100);return response;
    }};
    await assert.rejects(invokeExecutionAdmission(binding,{approver:delayed}));
    evidence.push({case:'late grant beyond total one-second challenge budget',transportRejected:true});
  }else if(phase==='prepare'&&mode==='revoked'){
    await assert.rejects(invokeExecutionAdmission(binding,{approver}));
    posting=true;evidence.push({case:'posting permission revoked',transportRejected:true});
  }else{
    const result=await invokeExecutionAdmission(binding,{approver});
    const expected=['expire','rollback'].includes(mode)?'unknown':'verified';
    assert.equal(result.state,expected);
    if(phase==='reopen')assert.equal(result.duplicate,true);
    evidence.push({case:mode,state:result.state,duplicate:result.duplicate===true});
  }
}
const result={sourceHost:'gateway-host',backendHost:'server-host',phase,genuineDiscord:false,
  productionMutationsEnabled:false,effectScope:'disposable_private_files_only',permissionReads:reads,evidence};
writeFileSync(join(root,'source-'+phase+'-evidence.json'),JSON.stringify(result,null,2),{mode:0o600});
console.log(JSON.stringify(result,null,2));
