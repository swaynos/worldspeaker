import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,realpath,writeFile,readFile,chmod,rm,mkdir} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {execFileSync} from 'node:child_process';
import {request} from 'node:https';
import {X509Certificate} from 'node:crypto';
import {AdministrativeJournal} from '../../companion/src/administration/journal.mjs';
import {AdministrativeExecutor} from '../../companion/src/administration/execution.mjs';
import {AdministrativeScheduler} from '../../companion/src/administration/scheduling.mjs';
import {ConversationReceipts} from '../../companion/src/administration/conversation-receipts.mjs';
import {createConversationAdmission,bindConversationApprover} from '../../companion/src/administration/conversation-admission.mjs';
import {conversationDigest} from '../../companion/src/administration/conversation-wire.mjs';
import {invokeConversationAdmission} from '../../companion/src/administration/client.mjs';
import {registerRemoteConversation} from '../../companion/src/administration/remote-conversation.mjs';
import {administrationServer} from './readonly-service.mjs';
import {createExecutionAdmission} from '../../companion/src/administration/execution-admission.mjs';
import {executeConversationResult,bindReceiptExecutionApprover} from '../../companion/src/administration/receipt-execution.mjs';
import {PassThrough} from 'node:stream';
import {fileURLToPath} from 'node:url';
import {MaintenanceJobs,maintenanceDigest} from '../../companion/src/administration/maintenance-jobs.mjs';
import {MaintenanceService,maintenanceWorkerIdentity} from '../../companion/src/administration/maintenance-service.mjs';
import {MaintenanceConsent} from '../../companion/src/administration/maintenance-consent.mjs';
import {submitRemoteMaintenance,remoteMaintenanceStatus} from '../../companion/src/administration/remote-maintenance.mjs';
import {invokeMaintenancePermission} from '../../companion/src/administration/client.mjs';

const binding={agent:'zeus',account:'default',guild:'1000000000000000001',channel:'2000000000000000001'};
const target={server:'VoiceSurvival',worldId:'00000000-0000-4000-8000-000000000001'};
const sender='323456789012345678',plan={operation:'world.gamerule.set',parameters:{rule:'minecraft:keep_inventory',value:true}};
const timing=()=>({startAt:Date.now()+60000,repeatEveryMillis:0,maxOccurrences:1});
const deferred=()=>{let resolve;return {promise:new Promise(r=>{resolve=r}),resolve:()=>resolve()};};

async function fixture(t,{enabled=true,backendClockOffset=0,execution=false,maintenance=false,autoMaintenance=false}={}){
  const root=await realpath(await mkdtemp(join(tmpdir(),'ws-remote-conversation-')));
  const ssl=(...args)=>execFileSync('openssl',args,{cwd:root,stdio:'pipe'});
  await writeFile(join(root,'conf'),'[req]\ndistinguished_name=dn\n[dn]\n[ca]\nbasicConstraints=critical,CA:TRUE\n[leaf]\nsubjectAltName=IP:127.0.0.1\nbasicConstraints=CA:FALSE\n');
  ssl('req','-new','-x509','-newkey','rsa:2048','-nodes','-days','1','-subj','/CN=ConversationFixtureCA',
    '-config','conf','-extensions','ca','-out','ca.pem','-keyout','ca.key');
  for(const [index,who] of (maintenance?['server','client','other','provider','backend']:['server','client','other']).entries()){
    ssl('req','-new','-newkey','rsa:2048','-nodes','-subj',`/CN=${who}`,'-out',who+'.csr','-keyout',who+'.key');
    ssl('x509','-req','-in',who+'.csr','-CA','ca.pem','-CAkey','ca.key','-set_serial',String(index+1),
      '-days','1','-extfile','conf','-extensions','leaf','-out',who+'.pem');
  }
  for(const file of ['ca.pem','client.pem','client.key'])await chmod(join(root,file),0o600);
  const [ca,cert,key,client,clientKey,other,otherKey]=await Promise.all(
    ['ca.pem','server.pem','server.key','client.pem','client.key','other.pem','other.key'].map(name=>readFile(join(root,name))));
  let posting=true,captures=0,effects=0,capture=async()=>({target,state:{value:false}}),reads=0,waitPermission=async()=>{};
  t.mock.method(globalThis,'fetch',async url=>{
    reads++;await waitPermission();
    if(url.endsWith('/channels/'+binding.channel))return Response.json({id:binding.channel,type:0,guild_id:binding.guild,permission_overwrites:[]});
    if(url.endsWith('/guilds/'+binding.guild))return Response.json({id:binding.guild,roles:[{id:binding.guild,permissions:posting?'3072':'1024'}]});
    return Response.json({user:{id:sender},roles:[]});
  });
  const journal=new AdministrativeJournal(join(root,'operations.sqlite'));
  const handlers={'world.gamerule.set':{capture(...args){captures++;return capture(...args)},
    apply(_args,{commit}){return commit(admit=>admit({target,state:{value:false}},()=>{effects++;return {applied:true}}))},
    verify(){return {verified:true,target,observation:{value:true}}}}};
  const maintenanceHandlers=maintenance?{'lifecycle.stop':{capture(){return {target,state:{value:0,
    maintenance:{mode:'service_owned_job',maxQueueMillis:300000}}}},apply(){throw Error('Worker required')},verify(){throw Error('Worker required')}}}:{};
  const executor=new AdministrativeExecutor({journal,target,handlers:{...handlers,...maintenanceHandlers},mutationsEnabled:execution});
  const scheduler=new AdministrativeScheduler({path:join(root,'schedules.sqlite'),binding,target,handlers,
    capabilityRevision:'a'.repeat(64),getDiscord(){throw Error('server-host must not obtain a Discord token')}});
  const receiptOptions={path:join(root,'receipts.sqlite'),binding};
  const receipts=new ConversationReceipts(receiptOptions);
  let jobs,jobService,consents,provider,providerConfig,consentOptions,workerConfig,consentTime=Date.now();
  if(maintenance){
    const script=join(root,'worker.mjs'),configPath=join(root,'worker.json');
    execFileSync(fileURLToPath(new URL('../node_modules/.bin/esbuild',import.meta.url)),[
      fileURLToPath(new URL('./maintenance-job-worker-fixture.mjs',import.meta.url)),
      '--bundle','--platform=node','--format=esm','--outfile='+script],{stdio:'pipe'});
    await chmod(script,0o600);
    workerConfig={binding,target,journalPath:join(root,'operations.sqlite'),receiptsPath:receiptOptions.path,
      jobsPath:join(root,'jobs.sqlite'),effectFile:join(root,'effect'),gateFile:join(root,'gate')};
    await writeFile(configPath,JSON.stringify(workerConfig),{mode:0o600});
    const revision=maintenanceWorkerIdentity(script,configPath);
    jobs=new MaintenanceJobs({path:workerConfig.jobsPath,binding,target,capabilityRevision:revision,journal,receipts,enabled:true});
    jobService=new MaintenanceService({jobs,workerScript:script,workerConfig:configPath,capabilityRevision:revision,
      authorizeRequester:input=>invokeMaintenancePermission(providerConfig,input)});
    consentOptions={path:join(root,'source-consents.sqlite'),binding,target,capabilityRevision:revision,
      getDiscord:()=>({token:'fixture-only'}),enabled:true,now:()=>consentTime};
    consents=new MaintenanceConsent(consentOptions);
    provider=administrationServer({ca,cert:await readFile(join(root,'provider.pem')),key:await readFile(join(root,'provider.key')),
      clientFingerprint:new X509Certificate(await readFile(join(root,'backend.pem'))).fingerprint256},
      async()=>{throw Error('Provider is not a Minecraft endpoint')},{maintenancePermission:(...args)=>consents.authorize(...args)});
    await new Promise(resolve=>provider.listen(0,'127.0.0.1',resolve));
    const identity=join(root,'provider-client');await mkdir(identity,{mode:0o700});
    for(const [from,to] of [['ca.pem','ca.pem'],['backend.pem','client.pem'],['backend.key','client.key']])
      await writeFile(join(identity,to),await readFile(join(root,from)),{mode:0o600});
    providerConfig={endpoint:`https://127.0.0.1:${provider.address().port}/v1/administration`,identity};
  }
  const admission=createConversationAdmission({binding,receipts,journal,executor,scheduler,jobs:jobService,enabled,
    now:()=>Date.now()+backendClockOffset});
  let settled=deferred();
  const server=administrationServer({ca,cert,key,clientFingerprint:new X509Certificate(client).fingerprint256},
    async()=>({}),{conversation:async(...args)=>{try{return await admission(...args)}finally{settled.resolve()}},
      execution:execution?createExecutionAdmission({binding,receipts,journal,executor,enabled:true}):undefined});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(async()=>{
    server.closeAllConnections();await new Promise(resolve=>server.close(resolve));
    if(provider){provider.closeAllConnections();await new Promise(resolve=>provider.close(resolve));consents.close();jobs.close()}
    receipts.close();scheduler.close();journal.close();await rm(root,{recursive:true,force:true});
  });
  const config={...binding,endpoint:`https://127.0.0.1:${server.address().port}/v1/administration`,identity:root};
  const hooks=new Map();let factory,message=423456789012345678n;
  const events=registerRemoteConversation({pluginConfig:config,config:{channels:{discord:{token:'fixture-only'}}},
    on:(name,fn)=>hooks.set(name,fn),registerTool(value){factory=value}},
    {enabled:true,maintenanceConsents:autoMaintenance?{register:input=>consents.register(input)}:undefined});
  function turn(text,delta={}){
    const messageId=delta.messageId??String(++message),runId='run-'+messageId+'-'+String(++message),
      sessionKey=`agent:zeus:discord:channel:${binding.channel}`;
    const input={senderId:sender,messageId,content:text},hook={channelId:'discord',accountId:binding.account,
      conversationId:binding.channel,runId,sessionKey};
    hooks.get('message_received')(input,hook);
    const context={agentId:binding.agent,agentAccountId:binding.account,messageChannel:'discord',nativeChannelId:binding.channel,
      requesterSenderId:sender,runId,sessionKey,sessionId:'fixture-session',assertInvocationCurrent(){},...delta};
    const tools=factory.create(context);
    return {input,hook,context,async call(name,args={}){
      return (await tools.find(tool=>tool.name===name).execute('fixture-call',args)).details;
    },execute(result,enabled=true){
      return executeConversationResult(config,{enabled,context,binding,events,getDiscord:()=>({token:'fixture-only'}),result});
    },submit(result){return submitRemoteMaintenance({context,binding:config,events,consents,getDiscord:()=>({token:'fixture-only'}),result})},
    status(job){return remoteMaintenanceStatus({context,binding:config,events,getDiscord:()=>({token:'fixture-only'}),job})},
    end(){hooks.get('agent_end')({runId},hook)}};
  }
  const raw=(start,foreign=false)=>new Promise((resolve,reject)=>{
    const req=request(config.endpoint+'/conversation',{method:'POST',ca,cert:foreign?other:client,key:foreign?otherKey:clientKey,
      agent:false,headers:{'content-type':'application/x-ndjson'}},res=>{res.resume();res.on('end',()=>resolve(res.statusCode))});
    req.on('error',reject);req.end(JSON.stringify(start)+'\n');
  });
  return {config,events,receipts,journal,scheduler,executor,turn,raw,reads:()=>reads,effects:()=>effects,captures:()=>captures,
    jobs,jobService,providerConfig,workerConfig,get consents(){return consents},
    tickConsents(delta){consentTime+=delta},
    reopenConsents(enabled=true){consents.close();consents=new MaintenanceConsent({...consentOptions,enabled})},
    revoke(){posting=false},restore(){posting=true},capture(fn){capture=fn},waitPermission(fn){waitPermission=fn},
    setClockOffset(value){backendClockOffset=value},
    approver(turn,action,payload){return bindConversationApprover({context:turn.context,binding,events,
      getDiscord:()=>({token:'fixture-only'}),action,payload})},
    settled:()=>settled.promise,resetSettled(){settled=deferred()},receiptOptions};
}

test('real pinned mTLS prepares a native schedule and confirms through complete backend-owned snapshots',async t=>{
  const f=await fixture(t),request=f.turn('Schedule keep inventory');
  const proposal=await request.call('worldspeaker_admin_propose_schedule',{...plan,timing:timing()});
  assert.equal(proposal.status,'recorded');assert.equal(proposal.record.schedule.state,'awaiting_confirmation');
  const yes=f.turn('yes'),confirmed=await yes.call('worldspeaker_admin_native_reply');
  assert.equal(confirmed.record.state,'active');assert.equal(confirmed.record.confirmation_event,yes.input.messageId);
  assert.equal((await yes.call('worldspeaker_admin_native_reply')).duplicate,true);
  assert.equal((await f.scheduler.tick()).enabled,false);assert.equal(f.effects(),0);
  assert.ok(f.reads()>=18);
});
test('remote yes cannot select across namespaces or retarget later after one namespace changes',async t=>{
  const f=await fixture(t),immediate=await f.turn('Change it now').call('worldspeaker_admin_propose_operation',plan);
  const schedule=await f.turn('Schedule it').call('worldspeaker_admin_propose_schedule',{...plan,timing:timing()});
  const ambiguous=f.turn('yes');
  assert.equal((await ambiguous.call('worldspeaker_admin_native_reply')).status,'rejected');
  assert.equal((await f.turn('confirm schedule '+schedule.record.schedule.id).call('worldspeaker_admin_native_reply')).record.state,'active');
  assert.equal((await ambiguous.call('worldspeaker_admin_native_reply')).status,'rejected');
  assert.equal(f.journal.get(immediate.record.id).state,'awaiting_confirmation');assert.equal(f.effects(),0);
});
test('the backend recomputes both namespaces after a remote permission challenge wait',async t=>{
  const f=await fixture(t),schedule=await f.turn('Schedule it').call('worldspeaker_admin_propose_schedule',{...plan,timing:timing()});
  const earlier=f.turn('Change it now'),yes=f.turn('yes'),entered=deferred(),release=deferred();
  const before=f.reads();let first=true;
  f.waitPermission(async()=>{if(first&&f.reads()===before+4){first=false;entered.resolve();await release.promise}});
  const pending=yes.call('worldspeaker_admin_native_reply');await entered.promise;
  await earlier.call('worldspeaker_admin_propose_operation',plan);release.resolve();
  assert.equal((await pending).status,'unknown');
  assert.equal(f.scheduler.pendingRecords(schedule.record.schedule.origin)[0].state,'awaiting_confirmation');
  assert.equal(f.effects(),0);
});
test('certificate pin, action, source scope and native payload tampering are rejected before capture',async t=>{
  const f=await fixture(t),request=f.turn('Schedule it'),approver=f.approver(request,'propose_schedule',{...plan,timing:timing()});
  assert.equal(await f.raw(approver.start,true),403);
  for(const mutate of [
    start=>{start.action='execute'},
    start=>{start.source.account='other'},
    start=>{start.event.origin.channel='2000000000000000002'},
    start=>{start.event.slot=1},
    start=>{start.payload.sender=sender}
  ]){
    const candidate=structuredClone(approver.start);mutate(candidate);
    const {requestId,...body}=candidate;candidate.requestId=conversationDigest(body);
    assert.equal(await f.raw(candidate),400);
  }
  assert.equal(f.captures(),0);assert.equal(f.effects(),0);
});
test('request-bound grants cannot be altered or borrowed from a different native request',async t=>{
  const f=await fixture(t),source=f.turn('Schedule it'),approver=f.approver(source,'propose_schedule',{...plan,timing:timing()});
  const bad={...approver,async grant(challenge,signal){return {...await approver.grant(challenge,signal),digest:'b'.repeat(64)}}};
  await assert.rejects(invokeConversationAdmission(f.config,{approver:bad}),/outcome unavailable/);
  assert.equal(f.captures(),0);assert.equal(f.effects(),0);
  const other=f.approver(f.turn('Schedule another'),'propose_schedule',{...plan,timing:timing()});
  await assert.rejects(invokeConversationAdmission(f.config,{approver:{...other,grant:approver.grant}}),/outcome unavailable/);
  assert.equal(f.captures(),0);
});
test('posting revocation before confirmation prevents a remote schedule from becoming active',async t=>{
  const f=await fixture(t),proposal=await f.turn('Schedule it').call('worldspeaker_admin_propose_schedule',{...plan,timing:timing()});
  f.revoke();await assert.rejects(f.turn('yes').call('worldspeaker_admin_native_reply'),/outcome unavailable/);
  assert.equal(f.scheduler.pendingRecords(proposal.record.schedule.origin)[0].state,'awaiting_confirmation');
  assert.equal(f.effects(),0);
});
test('native run end disconnects an in-flight handoff, persists unknown and forbids late capture or replay',async t=>{
  const f=await fixture(t),entered=deferred(),release=deferred(),source=f.turn('Schedule it'),args={...plan,timing:timing()};
  f.capture(async()=>{entered.resolve();await release.promise;return {target,state:{value:false}}});
  const pending=source.call('worldspeaker_admin_propose_schedule',args);await entered.promise;
  source.end();await assert.rejects(pending,/outcome unavailable/);await f.settled();
  const origin={platform:'discord',guild:binding.guild,channel:binding.channel,sender,message:source.input.messageId};
  assert.equal(f.receipts.get(origin).result.status,'unknown');
  release.resolve();await new Promise(resolve=>setImmediate(resolve));
  assert.equal(f.scheduler.pendingRecords(origin).length,0);
  const reopened=new ConversationReceipts(f.receiptOptions);
  try{assert.equal(reopened.get(origin).result.status,'unknown')}finally{reopened.close()}
  const retry=f.turn('Schedule it',{messageId:source.input.messageId});
  assert.equal((await retry.call('worldspeaker_admin_propose_schedule',args)).status,'unknown');
  assert.equal(f.captures(),1);assert.equal(f.effects(),0);
});
test('one remote native event cannot become separate immediate and scheduled proposals',async t=>{
  const f=await fixture(t),source=f.turn('Schedule it'),args={...plan,timing:timing()};
  assert.equal((await source.call('worldspeaker_admin_propose_schedule',args)).status,'recorded');
  assert.equal((await source.call('worldspeaker_admin_propose_schedule',args)).duplicate,true);
  assert.equal((await source.call('worldspeaker_admin_propose_operation',plan)).status,'unavailable');
  assert.equal(f.captures(),1);assert.equal(f.effects(),0);
});
test('authenticated coordinator remains explicitly default-off',async t=>{
  const f=await fixture(t,{enabled:false});
  await assert.rejects(f.turn('Schedule it').call('worldspeaker_admin_propose_schedule',{...plan,timing:timing()}),/outcome unavailable/);
  assert.equal(f.captures(),0);assert.equal(f.effects(),0);
});
test('cross-host clock offsets do not extend or invalidate nonce-bound one-second freshness',async t=>{
  const f=await fixture(t,{backendClockOffset:10000});
  const proposal=await f.turn('Schedule it').call('worldspeaker_admin_propose_schedule',{...plan,timing:timing()});
  assert.equal(proposal.status,'recorded');
  assert.equal((await f.turn('yes').call('worldspeaker_admin_native_reply')).record.state,'active');
  assert.equal(f.effects(),0);
});
test('backend deadline expiry or clock rollback during a grant prevents capture rather than renewing freshness',async t=>{
  const f=await fixture(t);
  for(const offset of [2000,-2000]){
    f.setClockOffset(0);
    const approver=f.approver(f.turn('Schedule it'),'propose_schedule',{...plan,timing:timing()});
    await assert.rejects(invokeConversationAdmission(f.config,{approver:{...approver,async grant(challenge,signal){
      const result=await approver.grant(challenge,signal);f.setClockOffset(offset);return result;
    }}}),/outcome unavailable/);
  }
  assert.equal(f.captures(),0);assert.equal(f.effects(),0);
});
test('durable native confirmation receipt bridges remote preparation to execution without reconstructed pending facts',async t=>{
  const f=await fixture(t,{execution:true});
  const proposal=await f.turn('Change keep inventory now').call('worldspeaker_admin_propose_operation',plan);
  assert.equal(proposal.record.state,'awaiting_confirmation');assert.equal(f.effects(),0);
  const yes=f.turn('yes'),confirmed=await yes.call('worldspeaker_admin_native_reply');
  assert.equal((await yes.execute(confirmed)).state,'verified');assert.equal(f.effects(),1);
  assert.equal((await yes.execute(confirmed)).duplicate,true);assert.equal(f.effects(),1);
});
test('neither an unconfirmed proposal, schedule receipt nor rejected reply can authorize an immediate effect',async t=>{
  const f=await fixture(t,{execution:true}),request=f.turn('Change keep inventory now');
  const proposal=await request.call('worldspeaker_admin_propose_operation',plan);
  await assert.rejects(request.execute(proposal),/not execution-ready/);
  const scheduled=await f.turn('Schedule it').call('worldspeaker_admin_propose_schedule',{...plan,timing:timing()});
  const yes=f.turn('yes'),rejected=await yes.call('worldspeaker_admin_native_reply');
  assert.equal(rejected.status,'rejected');
  await assert.rejects(yes.execute(rejected),/receipt unavailable/);
  await assert.rejects(yes.execute(scheduled),/receipt unavailable/);assert.equal(f.effects(),0);
});
test('a fabricated ready response without a corresponding durable native-event receipt cannot bypass the coordinator',async t=>{
  const f=await fixture(t,{execution:true}),request=f.turn('Change keep inventory now'),native=f.events.resolve(request.context);
  const local={origin:native.origin,assertCurrent(){},async authorize(){}};
  const record=await f.executor.propose({origin:native.origin,slot:0,...plan},local);
  const confirming=f.turn('yes'),confirmNative=f.events.resolve(confirming.context);
  const ready=await f.executor.confirm(record.id,'yes',{...local,origin:confirmNative.origin});
  const forged={status:'recorded',namespace:'operation',action:'confirm',executionEnabled:false,record:ready};
  await assert.rejects(confirming.execute(forged),/outcome unavailable/);assert.equal(f.effects(),0);
  const real=await f.turn('Change keep inventory now').call('worldspeaker_admin_propose_operation',plan);
  const nativeConfirm=f.turn('confirm operation '+real.record.id);
  const receipt=await nativeConfirm.call('worldspeaker_admin_native_reply');
  const altered=structuredClone(receipt);altered.record.parameters.arguments.value=false;
  await assert.rejects(nativeConfirm.execute(altered),/outcome unavailable/);
  assert.equal(f.effects(),0);
});
test('execution is default-off at source and cannot transfer a valid receipt to another native message',async t=>{
  const f=await fixture(t,{execution:true});
  await f.turn('Change keep inventory now').call('worldspeaker_admin_propose_operation',plan);
  const yes=f.turn('yes'),ready=await yes.call('worldspeaker_admin_native_reply');
  await assert.rejects(yes.execute(ready,false),/disabled/);
  await assert.rejects(f.turn('yes').execute(ready),/event unavailable/);assert.equal(f.effects(),0);
});
test('fresh posting rights are required at execution even after a durable confirmation receipt',async t=>{
  const f=await fixture(t,{execution:true});
  await f.turn('Change keep inventory now').call('worldspeaker_admin_propose_operation',plan);
  const yes=f.turn('yes'),ready=await yes.call('worldspeaker_admin_native_reply');
  f.revoke();await assert.rejects(yes.execute(ready),/outcome unavailable/);assert.equal(f.effects(),0);
});
test('a receipt-bound execution route cannot substitute a different journal reader for its executor',async t=>{
  const f=await fixture(t,{execution:true});
  await f.turn('Change keep inventory now').call('worldspeaker_admin_propose_operation',plan);
  const yes=f.turn('yes'),result=await yes.call('worldspeaker_admin_native_reply');
  const approver=bindReceiptExecutionApprover({context:yes.context,binding,events:f.events,
    getDiscord:()=>({token:'fixture-only'}),result});
  const foreignReader={get:id=>f.journal.get(id)};
  const admission=createExecutionAdmission({binding,receipts:f.receipts,journal:foreignReader,executor:f.executor,enabled:true});
  const stream=new PassThrough();stream.end(JSON.stringify(approver.start)+'\n');
  await assert.rejects(admission(stream,{}, {signal:new AbortController().signal,assertCurrent(){}}),/scope mismatch/);
  assert.equal(f.effects(),0);
});
test('native remote submission and status use recorded source consent and a separate pinned permission role',async t=>{
  const f=await fixture(t,{maintenance:true});
  await f.turn('Stop as a maintenance job').call('worldspeaker_admin_propose_operation',{operation:'lifecycle.stop',parameters:{}});
  const confirming=f.turn('yes'),ready=await confirming.call('worldspeaker_admin_native_reply');
  const submitted=await confirming.submit(ready);assert.equal(submitted.job.state,'queued');confirming.end();
  assert.equal((await f.jobService.runNext()).state,'verified');
  assert.equal(await readFile(f.workerConfig.effectFile,'utf8'),'one effect');
  const status=await f.turn('Check job status').status(submitted.job.id);assert.equal(status.job.state,'verified');
});
test('permission provider rejects arbitrary identities, durable nonce replay, wrong roles and disabled configuration',async t=>{
  const f=await fixture(t,{maintenance:true});
  await f.turn('Stop as a maintenance job').call('worldspeaker_admin_propose_operation',{operation:'lifecycle.stop',parameters:{}});
  const confirming=f.turn('yes'),ready=await confirming.call('worldspeaker_admin_native_reply');await confirming.submit(ready);
  const claimed=f.jobs.claim(),request={delegation:claimed.delegation,digest:claimed.digest,nonce:'a'.repeat(64)};
  assert.equal((await invokeMaintenancePermission(f.providerConfig,request)).allowed,true);
  f.reopenConsents();
  assert.equal((await invokeMaintenancePermission(f.providerConfig,request)).allowed,false);
  const forged=structuredClone(request);forged.delegation.origin.sender='323456789012345679';
  forged.digest=maintenanceDigest(forged.delegation);forged.nonce='b'.repeat(64);
  assert.equal((await invokeMaintenancePermission(f.providerConfig,forged)).allowed,false);
  await assert.rejects(invokeMaintenancePermission({...f.config,endpoint:f.providerConfig.endpoint},request),/unavailable/);
  f.reopenConsents(false);
  assert.equal((await invokeMaintenancePermission(f.providerConfig,{...request,nonce:'c'.repeat(64)})).allowed,false);
});
test('revoked original requester cannot start a queued job through the authenticated provider',async t=>{
  const f=await fixture(t,{maintenance:true});
  await f.turn('Stop as a maintenance job').call('worldspeaker_admin_propose_operation',{operation:'lifecycle.stop',parameters:{}});
  const confirming=f.turn('yes'),ready=await confirming.call('worldspeaker_admin_native_reply');
  const submitted=await confirming.submit(ready);confirming.end();f.revoke();
  assert.equal((await f.jobService.runNext()).state,'failed');
  await assert.rejects(readFile(f.workerConfig.effectFile),/ENOENT/);
  f.restore();assert.equal((await f.turn('Status').status(submitted.job.id)).job.state,'failed');
});
test('complete cancellation selection includes maintenance and never resurfaces a cancelled job as an operation',async t=>{
  const f=await fixture(t,{maintenance:true});
  await f.turn('Stop as a maintenance job').call('worldspeaker_admin_propose_operation',{operation:'lifecycle.stop',parameters:{}});
  const confirming=f.turn('yes'),ready=await confirming.call('worldspeaker_admin_native_reply');
  const submitted=await confirming.submit(ready);
  const immediate=await f.turn('Change keep inventory now').call('worldspeaker_admin_propose_operation',plan);
  assert.equal((await f.turn('cancel').call('worldspeaker_admin_native_reply')).status,'rejected');
  const cancelled=await f.turn('cancel maintenance '+submitted.job.id).call('worldspeaker_admin_native_reply');
  assert.equal(cancelled.namespace,'maintenance');assert.equal(cancelled.record.state,'cancelled');
  const remaining=await f.turn('cancel').call('worldspeaker_admin_native_reply');
  assert.equal(remaining.record.id,immediate.record.id);
  assert.equal(await f.jobService.runNext(),undefined);
});
test('explicit factory opt-in submits only the confirmed maintenance receipt and exposes read-only job status',async t=>{
  const f=await fixture(t,{maintenance:true,autoMaintenance:true});
  const proposed=await f.turn('Stop as a maintenance job').call('worldspeaker_admin_propose_operation',
    {operation:'lifecycle.stop',parameters:{}});
  assert.equal(proposed.record.state,'awaiting_confirmation');assert.equal(await f.jobService.runNext(),undefined);
  const confirming=f.turn('yes'),submitted=await confirming.call('worldspeaker_admin_native_reply');
  assert.equal(submitted.namespace,'maintenance');assert.equal(submitted.job.state,'queued');confirming.end();
  assert.equal((await f.turn('Status').call('worldspeaker_admin_maintenance_status',{job:submitted.job.id})).job.state,'queued');
  await assert.rejects(f.turn('Status').call('worldspeaker_admin_maintenance_status',{job:submitted.job.id,sender}),/Invalid/);
  assert.equal((await f.jobService.runNext()).state,'verified');
});
test('source consent expires durably and clock rollback cannot revive background authority',async t=>{
  const f=await fixture(t,{maintenance:true});
  await f.turn('Stop as a maintenance job').call('worldspeaker_admin_propose_operation',{operation:'lifecycle.stop',parameters:{}});
  const confirming=f.turn('yes'),ready=await confirming.call('worldspeaker_admin_native_reply');await confirming.submit(ready);
  const claim=f.jobs.claim(),request={delegation:claim.delegation,digest:claim.digest,nonce:'d'.repeat(64)};
  f.tickConsents(300001);
  assert.equal((await invokeMaintenancePermission(f.providerConfig,request)).allowed,false);
  f.reopenConsents();f.tickConsents(-300001);
  assert.equal((await invokeMaintenancePermission(f.providerConfig,{...request,nonce:'e'.repeat(64)})).allowed,false);
});
test('source consent cannot be transferred to another native message or registered after invocation end',async t=>{
  const f=await fixture(t,{maintenance:true});
  await f.turn('Stop as a maintenance job').call('worldspeaker_admin_propose_operation',{operation:'lifecycle.stop',parameters:{}});
  const confirming=f.turn('yes'),ready=await confirming.call('worldspeaker_admin_native_reply');
  await assert.rejects(f.turn('yes again').submit(ready),/event mismatch/);
  confirming.end();await assert.rejects(confirming.submit(ready));
  assert.equal(await f.jobService.runNext(),undefined);
});
test('a slow source permission lookup cannot issue a late grant or cache authority for the next request',async t=>{
  const f=await fixture(t,{maintenance:true});
  await f.turn('Stop as a maintenance job').call('worldspeaker_admin_propose_operation',{operation:'lifecycle.stop',parameters:{}});
  const confirming=f.turn('yes'),ready=await confirming.call('worldspeaker_admin_native_reply');await confirming.submit(ready);
  const claim=f.jobs.claim(),entered=deferred(),release=deferred();
  f.waitPermission(async()=>{entered.resolve();await release.promise});
  const permission=invokeMaintenancePermission(f.providerConfig,
    {delegation:claim.delegation,digest:claim.digest,nonce:'f'.repeat(64)});
  await entered.promise;
  try{await assert.rejects(permission,/unavailable/)}finally{release.resolve()}
  f.waitPermission(async()=>{});f.revoke();
  assert.equal((await invokeMaintenancePermission(f.providerConfig,
    {delegation:claim.delegation,digest:claim.digest,nonce:'1'.repeat(64)})).allowed,false);
});
