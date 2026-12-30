// Private bidirectional host qualification. No live Discord or Minecraft access.
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,existsSync,realpathSync} from 'node:fs';
import {join,basename} from 'node:path';
import {X509Certificate,randomBytes} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {request as httpsRequest} from 'node:https';
import {setTimeout as delay} from 'node:timers/promises';
import {administrationServer} from './readonly-service.mjs';
import {AdministrativeJournal} from '../../companion/src/administration/journal.mjs';
import {AdministrativeExecutor} from '../../companion/src/administration/execution.mjs';
import {AdministrativeScheduler} from '../../companion/src/administration/scheduling.mjs';
import {ConversationReceipts} from '../../companion/src/administration/conversation-receipts.mjs';
import {createConversationAdmission} from '../../companion/src/administration/conversation-admission.mjs';
import {registerRemoteConversation} from '../../companion/src/administration/remote-conversation.mjs';
import {MaintenanceConsent} from '../../companion/src/administration/maintenance-consent.mjs';
import {MaintenanceJobs} from '../../companion/src/administration/maintenance-jobs.mjs';
import {MaintenanceService,maintenanceWorkerIdentity} from '../../companion/src/administration/maintenance-service.mjs';
import {invokeMaintenancePermission} from '../../companion/src/administration/client.mjs';

const root=realpathSync(process.argv[2]),role=process.argv[3];
if(!basename(root).startsWith('coordinator-')||!['source','backend'].includes(role))throw Error('Private callback fixture required');
const path=name=>join(root,name),load=name=>readFileSync(path(name));
const json=name=>JSON.parse(load(name)),save=(name,value)=>writeFileSync(path(name),JSON.stringify(value,null,2),{mode:0o600});
const binding={agent:'zeus',account:'default',guild:'1000000000000000001',channel:'2000000000000000001'};
const target={server:'VoiceSurvival',worldId:'00000000-0000-4000-8000-000000000001'};
const config=json('host-config.json'),host=role==='source'?'192.0.2.20':'192.0.2.10';
if(config.host!==host)throw Error('Explicit private interface required');
let server,closeStores=()=>{},handle,closing=false,command='';
function transportCheck(endpoint){
  return new Promise((resolve,reject)=>{
    const request=httpsRequest(endpoint,{method:'GET',ca:load('ca.pem'),cert:load('client.pem'),
      key:load('client.key'),minVersion:'TLSv1.3',agent:false,signal:AbortSignal.timeout(5000)},response=>{
      response.resume();response.on('end',()=>resolve({status:response.statusCode}));
    });
    request.on('error',reject);request.end();
  });
}
if(role==='source'){
  let reads=0,message=423456789012459000n,events,factory,consents;
  const sender='323456789012345678',hooks=new Map();
  globalThis.fetch=async url=>{
    reads++;
    if(url.endsWith('/channels/'+binding.channel))return Response.json({id:binding.channel,type:0,guild_id:binding.guild,permission_overwrites:[]});
    if(url.endsWith('/guilds/'+binding.guild))return Response.json({id:binding.guild,roles:[
      {id:binding.guild,permissions:existsSync(path('revoked'))?'1024':'3072'}]});
    return Response.json({user:{id:sender},roles:[]});
  };
  function init(){
    if(consents)return;
    const remote=json('remote-config.json');
    consents=new MaintenanceConsent({path:path('source-consents.sqlite'),binding,target,
      capabilityRevision:remote.revision,getDiscord:()=>({token:'fixture-only'}),enabled:true});
    events=registerRemoteConversation({pluginConfig:{...binding,identity:root,endpoint:remote.endpoint},
      config:{channels:{discord:{token:'fixture-only'}}},on:(name,fn)=>hooks.set(name,fn),
      registerTool(value){factory=value}},{enabled:true,maintenanceConsents:consents});
    if(existsSync(path('source-state.json')))message=BigInt(json('source-state.json').nextMessage);
  }
  function turn(content){
    const messageId=String(++message),runId='callback-fixture-'+messageId,sessionKey=`agent:zeus:discord:channel:${binding.channel}`;
    const hook={channelId:'discord',accountId:binding.account,conversationId:binding.channel,runId,sessionKey};
    hooks.get('message_received')({senderId:sender,messageId,content},hook);
    const context={agentId:binding.agent,agentAccountId:binding.account,messageChannel:'discord',nativeChannelId:binding.channel,
      requesterSenderId:sender,runId,sessionKey,sessionId:'callback-fixture-session',assertInvocationCurrent(){}};
    return {async call(name,args={}){
      return (await factory.create(context).find(tool=>tool.name===name).execute('fixture-call',args)).details;
    },end(){hooks.get('agent_end')({runId},hook)}};
  }
  server=administrationServer({ca:load('ca.pem'),cert:load('server.pem'),key:load('server.key'),
    clientFingerprint:new X509Certificate(load('client-public.pem')).fingerprint256},
    async()=>{throw Error('No live observation authority')},{
      maintenancePermission:(...args)=>{init();return consents.authorize(...args)}});
  handle=async action=>{
    init();
    if(action==='prepare'){
      try{save('transport-preflight.json',await transportCheck(json('remote-config.json').endpoint))}
      catch(error){save('transport-preflight.json',{code:error.code??'unavailable'});throw error}
      const jobs=[];
      for(let index=0;index<2;index++){
        const request=turn('Stop the isolated maintenance fixture'),proposal=await request.call(
          'worldspeaker_admin_propose_operation',{operation:'lifecycle.stop',parameters:{}});
        assert.equal(proposal.record.state,'awaiting_confirmation');request.end();
        const confirm=turn('yes'),submitted=await confirm.call('worldspeaker_admin_native_reply');
        assert.equal(submitted.job.state,'queued');jobs.push(submitted.job.id);confirm.end();
      }
      save('source-state.json',{jobs,nextMessage:String(message+100n)});
      return {queued:jobs.length,originalInvocationsEnded:true,fixtureDiscordReads:reads};
    }
    if(action==='status'){
      const states=[];
      for(const job of json('source-state.json').jobs){
        const request=turn('Check job status'),result=await request.call('worldspeaker_admin_maintenance_status',{job});
        states.push(result.job.state);request.end();
      }
      save('source-state.json',{...json('source-state.json'),nextMessage:String(message+100n)});
      return {states,fixtureDiscordReads:reads};
    }
    throw Error('Unknown source fixture action');
  };
  closeStores=()=>consents?.close();
}else{
  const workerConfig={binding,target,journalPath:path('operations.sqlite'),receiptsPath:path('receipts.sqlite'),
    jobsPath:path('jobs.sqlite'),effectFile:path('effect'),gateFile:path('gate'),gateAfter:true,perJobEffects:true};
  // Identical bytes and revision across restarts; never rewrite an existing config.
  if(!existsSync(path('worker.json')))save('worker.json',workerConfig);
  assert.deepEqual(json('worker.json'),workerConfig);
  const revision=maintenanceWorkerIdentity(path('worker.mjs'),path('worker.json'));
  const journal=new AdministrativeJournal(workerConfig.journalPath),receipts=new ConversationReceipts({path:workerConfig.receiptsPath,binding});
  const handlers={'lifecycle.stop':{capture(){return {target,state:{value:0,
    maintenance:{mode:'service_owned_job',maxQueueMillis:300000}}}},apply(){throw Error('Worker required')},verify(){throw Error('Worker required')}}};
  const executor=new AdministrativeExecutor({journal,target,handlers});
  const scheduler=new AdministrativeScheduler({path:path('schedules.sqlite'),binding,target,handlers:{},
    capabilityRevision:revision,getDiscord(){throw Error('No Discord credentials on backend')}});
  const jobs=new MaintenanceJobs({path:workerConfig.jobsPath,binding,target,capabilityRevision:revision,journal,receipts,enabled:true});
  if(config.recover){
    // Owner receipt is written only after systemd all-process kill and independent
    // PID/service checks by the engineering fixture orchestrator.
    const receipt=json('previous-owner-stopped.json');
    assert.equal(receipt.allOwnedProcessesStopped,true);
    const recovered=jobs.recoverInterrupted(()=>receipt.allOwnedProcessesStopped);
    journal.recoverInterrupted();save('recovery.json',{recovered,originalOutcome:'unknown',replayed:false});
  }
  const permission={endpoint:config.providerEndpoint,identity:root};
  const service=new MaintenanceService({jobs,workerScript:path('worker.mjs'),workerConfig:path('worker.json'),
    capabilityRevision:revision,maxWorkerMillis:60000,
    authorizeRequester:input=>invokeMaintenancePermission(permission,input),
    onEvent:event=>{save('worker-event.json',event)}});
  const conversation=createConversationAdmission({binding,receipts,journal,executor,scheduler,jobs:service,enabled:true});
  server=administrationServer({ca:load('ca.pem'),cert:load('server.pem'),key:load('server.key'),
    clientFingerprint:new X509Certificate(load('client-public.pem')).fingerprint256},
    async()=>{throw Error('No live Minecraft authority')},{conversation});
  handle=async action=>{
    if(action==='transport')return transportCheck(config.providerEndpoint);
    if(action==='run'){
      const result=await service.runNext();
      return {job:result??null,activeWorkers:service.activeCount};
    }
    if(['probe','replay'].includes(action)){
      const db=new DatabaseSync(workerConfig.jobsPath,{readOnly:true});
      let row;try{row=db.prepare('SELECT delegation,digest FROM maintenance_jobs ORDER BY rowid LIMIT 1').get()}finally{db.close()}
      const request=action==='replay'?json('last-probe.json'):{delegation:JSON.parse(row.delegation),
        digest:row.digest,nonce:randomBytes(32).toString('hex')};
      if(action==='probe')save('last-probe.json',request);
      const result=await invokeMaintenancePermission(permission,request);
      return {allowed:result.allowed,nonceBound:result.nonce===request.nonce,digestBound:result.digest===request.digest};
    }
    throw Error('Unknown backend fixture action');
  };
  closeStores=()=>{assert.equal(service.activeCount,0);jobs.close();receipts.close();scheduler.close();journal.close()};
  server.fixtureRevision=revision;
}
// A previous unacknowledged control command is unknown, never retried on open.
if(existsSync(path('command.json')))command=json('command.json').id;
await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(config.port??0,host,resolve)});
save('ready.json',{host,port:server.address().port,pid:process.pid,revision:server.fixtureRevision??null});
const maximum=setTimeout(()=>{stop().catch(()=>process.exit(1))},180000);
async function stop(){
  if(closing)return;closing=true;clearTimeout(maximum);
  server.closeAllConnections();await new Promise(resolve=>server.close(resolve));
  closeStores();
}
process.on('SIGTERM',()=>{stop().catch(()=>process.exit(1))});
process.on('SIGINT',()=>{stop().catch(()=>process.exit(1))});
while(!closing){
  if(existsSync(path('command.json'))){
    const input=json('command.json');
    if(input.id!==command){
      command=input.id;
      try{save('result-'+command+'.json',{ok:true,result:await handle(input.action)})}
      catch(error){
        console.error(error.stack);
        save('result-'+command+'.json',{ok:false,error:'Private fixture action failed; inspect scoped evidence'});
      }
    }
  }
  await delay(25);
}
