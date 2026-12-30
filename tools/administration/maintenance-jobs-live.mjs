// Service owner stays responsive while pinned workers maintain isolated Minecraft.
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdirSync,existsSync} from 'node:fs';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {setTimeout} from 'node:timers/promises';
import {AdministrativeJournal} from '../../companion/src/administration/journal.mjs';
import {AdministrativeExecutor} from '../../companion/src/administration/execution.mjs';
import {ConversationReceipts} from '../../companion/src/administration/conversation-receipts.mjs';
import {AdministrativeScheduler} from '../../companion/src/administration/scheduling.mjs';
import {NativeDiscordEvents} from '../../companion/src/administration/native-events.mjs';
import {bindConversationIngress} from '../../companion/src/administration/conversation-ingress.mjs';
import {discordAuthority} from '../../companion/src/administration/discord-authority.mjs';
import {currentPoster} from '../../companion/src/discord-admin.mjs';
import {MaintenanceJobs} from '../../companion/src/administration/maintenance-jobs.mjs';
import {MaintenanceService,maintenanceWorkerIdentity} from '../../companion/src/administration/maintenance-service.mjs';
import {fixtureMaintenance} from './maintenance-job-live-worker.mjs';

const root=process.env.WS_WHITELIST_FIXTURE,container=process.env.WS_WHITELIST_CONTAINER;
if(!root||!/^WorldspeakerPlayerFixture-[0-9a-f]{12}$/.test(container??''))throw Error('Disposable maintenance job fixture required');
const binding={agent:'zeus',account:'default',guild:'1000000000000000001',channel:'2000000000000000001'};
const target={server:'VoiceSurvival',worldId:process.env.WS_WHITELIST_WORLD};
const config={binding,target,fixtureRoot:root,container,journalPath:join(root,'job-operations.sqlite'),
  receiptsPath:join(root,'job-receipts.sqlite'),jobsPath:join(root,'jobs.sqlite'),
  snapshotDirectory:join(root,'job-snapshots'),
  runtimeIdentity:createHash('sha256').update(readFileSync(join(root,'whitelist-administration.jar'))).digest('hex')};
mkdirSync(config.snapshotDirectory,{mode:0o700});
const configPath=join(root,'job-worker.json'),script=join(root,'maintenance-job-live-worker.mjs');
writeFileSync(configPath,JSON.stringify(config),{mode:0o600});
const revision=maintenanceWorkerIdentity(script,configPath),runtime=fixtureMaintenance(config);
const journal=new AdministrativeJournal(config.journalPath),receipts=new ConversationReceipts({path:config.receiptsPath,binding});
const executor=new AdministrativeExecutor({journal,target,handlers:runtime.handlers});
const scheduler=new AdministrativeScheduler({path:join(root,'job-schedules.sqlite'),binding,target,handlers:{},
  capabilityRevision:revision,getDiscord:()=>({token:'fixture-only'})});
let jobs=new MaintenanceJobs({path:config.jobsPath,binding,target,capabilityRevision:revision,journal,receipts,enabled:true});
let reads=0,event=423456789012449000n,run=0;
globalThis.fetch=async url=>{
  reads++;
  if(url.endsWith('/channels/'+binding.channel))return Response.json({id:binding.channel,type:0,guild_id:binding.guild,permission_overwrites:[]});
  if(url.endsWith('/guilds/'+binding.guild))return Response.json({id:binding.guild,roles:[{id:binding.guild,permissions:'3072'}]});
  return Response.json({user:{id:'323456789012345678'},roles:[]});
};
const events=new NativeDiscordEvents(binding),listeners=new Map();
function owner(){
  return new MaintenanceService({jobs,workerScript:script,workerConfig:configPath,capabilityRevision:revision,
    async authorizeRequester(request){
      const allowed=await currentPoster({token:'fixture-only'},binding,request.delegation.origin.sender);
      return {allowed,digest:request.digest,nonce:request.nonce};
    },onEvent:value=>listeners.get(value.stage)?.(value)});
}
let service=owner();
function turn(content){
  const messageId=String(++event),runId='job-source-'+(++run),sessionKey=`agent:zeus:discord:channel:${binding.channel}`;
  let active=true;
  const hook={channelId:'discord',accountId:binding.account,conversationId:binding.channel,runId,sessionKey};
  events.observe({senderId:'323456789012345678',messageId,content},hook);
  const context={agentId:binding.agent,agentAccountId:binding.account,messageChannel:'discord',nativeChannelId:binding.channel,
    requesterSenderId:'323456789012345678',runId,sessionKey,sessionId:'job-fixture-session',
    assertInvocationCurrent(){if(!active)throw Error('Original native invocation ended')}};
  const human=discordAuthority(context,binding,()=>({token:'fixture-only'})),native=events.resolve(context);
  return {ingress:bindConversationIngress({context,binding,events,receipts,journal,executor,scheduler,getDiscord:()=>({token:'fixture-only'})}),
    authority:{origin:native.origin,assertCurrent(){human.assertCurrent();native.assertCurrent()},authorize:()=>human.authorize()},
    end(){active=false;events.end({runId},hook)}};
}
async function submit(operation,parameters={}){
  const requesting=turn('Run '+operation+' as a maintenance job');
  await requesting.ingress.proposeOperation({operation,parameters});
  const confirming=turn('yes');await confirming.ingress.reply({});
  const result=await service.submit(confirming.authority);
  requesting.end();confirming.end();
  return result;
}
async function perform(operation,parameters={}){
  const submitted=await submit(operation,parameters),work=await service.runNext();
  assert.equal(work.id,submitted.id);assert.equal(work.state,'verified');return work;
}
async function ready(){
  const limit=performance.now()+120000;
  while(performance.now()<limit){
    if(runtime.lifecycle.inspect().ready)return;
    await setTimeout(100);
  }
  throw Error('Independent runtime readiness unavailable');
}
const evidence=[];
try{
  const submitted=await submit('lifecycle.restart');
  const began=new Promise(resolve=>listeners.set('lifecycle_begin',resolve)),work=service.runNext();
  await began;
  const responsive=await service.status(submitted.id,turn('Check maintenance status').authority);
  assert.equal(responsive.state,'admitted');
  assert.equal((await work).state,'verified');
  evidence.push({case:'service-owned restart after original native invocation ended',statusDuringEffect:'admitted',
    parentResponsive:true,state:'verified',freshExecutionPermission:true});
  await perform('lifecycle.stop');assert.equal(runtime.lifecycle.inspect().running,false);
  const backupJob=await perform('backup.create'),backup=backupJob.result.result.evidence.observation.backup;
  const restoreJob=await perform('backup.restore_isolated',{backup});
  assert.equal(restoreJob.result.result.evidence.observation.executionAuthority,false);
  await perform('lifecycle.start');await ready();
  evidence.push({case:'worker-owned stop, offline backup, isolated restore and start',
    backup,restoration:restoreJob.result.result.evidence.observation.restoration,ready:true});
  writeFileSync(join(root,'hold-after-restart'),'fault injection',{mode:0o600});
  const uncertain=await submit('lifecycle.restart');
  const effectDone=new Promise(resolve=>listeners.set('lifecycle_effect_done',resolve)),uncertainWork=service.runNext();
  const event=await effectDone;process.kill(event.pid,'SIGKILL');
  assert.equal((await uncertainWork).state,'unknown');
  await ready();assert.equal(service.activeCount,0);
  journal.recoverInterrupted();jobs.close();
  jobs=new MaintenanceJobs({path:config.jobsPath,binding,target,capabilityRevision:revision,journal,receipts,enabled:true});
  service=owner();
  assert.equal((await service.status(uncertain.id,turn('Check uncertain job').authority)).state,'unknown');
  assert.equal(await service.runNext(),undefined);
  assert.equal(existsSync(join(config.snapshotDirectory,'maintenance.lock')),true);
  evidence.push({case:'worker killed after actual lifecycle command; reopen and recovery',state:'unknown',
    independentlyReady:true,replayActions:0,uncertainLaneBlocked:true,writerLockRetained:true});
  console.log(JSON.stringify({method:'service owner plus pinned subprocess workers against isolated Minecraft',
    genuineDiscord:false,authenticatedMinecraftClients:false,productionMutationsEnabled:false,
    productionRemoteMaintenanceQualified:false,permissionFixtureReads:reads,evidence},null,2));
}finally{
  assert.equal(service.activeCount,0);jobs.close();scheduler.close();receipts.close();journal.close();
}
