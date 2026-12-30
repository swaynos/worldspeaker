// Service-owned flush against generated Minecraft only; synthetic Discord REST.
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,existsSync} from 'node:fs';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {randomBytes} from 'node:crypto';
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
import {dockerWorldMutationTransport} from '../../companion/src/administration/whitelist-handler.mjs';
import {fixtureWorldSave} from './world-save-live-worker.mjs';
const root=process.env.WS_WHITELIST_FIXTURE,container=process.env.WS_WHITELIST_CONTAINER;
if(!root||!/^WorldspeakerPlayerFixture-[0-9a-f]{12}$/.test(container??''))throw Error('Disposable world-save fixture required');
const target={server:'VoiceSurvival',worldId:process.env.WS_WHITELIST_WORLD};
const binding={agent:'zeus',account:'default',guild:'1000000000000000001',channel:'2000000000000000001'};
const config={binding,target,fixtureRoot:root,container,journalPath:join(root,'save-operations.sqlite'),
  receiptsPath:join(root,'save-receipts.sqlite'),jobsPath:join(root,'save-jobs.sqlite')};
const script=join(root,'world-save-live-worker.mjs'),configPath=join(root,'save-worker.json');
writeFileSync(configPath,JSON.stringify(config),{mode:0o600});
const revision=maintenanceWorkerIdentity(script,configPath),handlers=fixtureWorldSave(config);
const journal=new AdministrativeJournal(config.journalPath),receipts=new ConversationReceipts({path:config.receiptsPath,binding});
const executor=new AdministrativeExecutor({journal,target,handlers});
const scheduler=new AdministrativeScheduler({path:join(root,'save-schedules.sqlite'),binding,target,handlers:{},
  capabilityRevision:revision,getDiscord:()=>({token:'fixture-only'})});
const jobOptions={path:config.jobsPath,binding,target,capabilityRevision:revision,journal,receipts,enabled:true};
let jobs=new MaintenanceJobs(jobOptions),posting=true,reads=0,event=423456789012469000n,run=0;
globalThis.fetch=async url=>{
  reads++;
  if(url.endsWith('/channels/'+binding.channel))return Response.json({id:binding.channel,type:0,guild_id:binding.guild,permission_overwrites:[]});
  if(url.endsWith('/guilds/'+binding.guild))return Response.json({id:binding.guild,roles:[{id:binding.guild,permissions:posting?'3072':'1024'}]});
  return Response.json({user:{id:'323456789012345678'},roles:[]});
};
const events=new NativeDiscordEvents(binding),listeners=new Map();
function owner(){return new MaintenanceService({jobs,workerScript:script,workerConfig:configPath,capabilityRevision:revision,
  async authorizeRequester(request){
    const allowed=await currentPoster({token:'fixture-only'},binding,request.delegation.origin.sender,{signal:request.signal});
    return {allowed,digest:request.digest,nonce:request.nonce};
  },onEvent:value=>listeners.get(value.stage)?.(value)});
}
let service=owner();
function turn(content){
  const messageId=String(++event),runId='save-source-'+(++run),sessionKey=`agent:zeus:discord:channel:${binding.channel}`;
  let active=true;
  const hook={channelId:'discord',accountId:binding.account,conversationId:binding.channel,runId,sessionKey};
  events.observe({senderId:'323456789012345678',messageId,content},hook);
  const context={agentId:binding.agent,agentAccountId:binding.account,messageChannel:'discord',nativeChannelId:binding.channel,
    requesterSenderId:'323456789012345678',runId,sessionKey,sessionId:'save-fixture-session',
    assertInvocationCurrent(){if(!active)throw Error('Source invocation ended')}};
  const human=discordAuthority(context,binding,()=>({token:'fixture-only'})),native=events.resolve(context);
  return {ingress:bindConversationIngress({context,binding,events,receipts,journal,executor,scheduler,jobs:service,getDiscord:()=>({token:'fixture-only'})}),
    authority:{origin:native.origin,assertCurrent(){human.assertCurrent();native.assertCurrent()},authorize:()=>human.authorize()},
    end(){active=false;events.end({runId},hook)}};
}
async function submit(){
  const requesting=turn('Save the world as a service-owned job');
  const result=await requesting.ingress.proposeOperation({operation:'world.save',parameters:{}});
  assert.equal(result.record.state,'requested');
  const job=await service.submit(requesting.authority);requesting.end();return job;
}
const rcon=command=>execFileSync('docker',['exec',container,'rcon-cli',command],
  {encoding:'utf8',timeout:5000,maxBuffer:16384,stdio:['ignore','pipe','pipe']}).trim();
const direct=dockerWorldMutationTransport(container);
const inspect=()=>direct('inspect',{version:1,nonce:randomBytes(16).toString('hex'),target,operation:'world.save',arguments:{}});
async function ready(){
  const limit=Date.now()+90000;
  while(Date.now()<limit){
    try{if(/players online/.test(rcon('list')))return}catch{}
    await setTimeout(100);
  }
  throw Error('Isolated runtime readiness expired');
}
async function crashRestart(){
  execFileSync('docker',['kill','--signal','KILL',container],{timeout:10000,stdio:'pipe'});
  execFileSync('docker',['start',container],{timeout:15000,stdio:'pipe'});await ready();
}
const evidence=[];
try{
  rcon('execute in minecraft:the_nether run forceload add 0 0');
  const loadDeadline=Date.now()+30000;let loaded=false;
  while(Date.now()<loadDeadline){
    if(/players online/.test(rcon('execute in minecraft:the_nether if loaded 1 69 1 run list'))){loaded=true;break}
    await setTimeout(100);
  }
  assert.equal(loaded,true);
  rcon('setblock 8 69 8 minecraft:gold_block');
  rcon('execute in minecraft:the_nether run setblock 1 69 1 minecraft:diamond_block');
  rcon('experience set AdminFixture 17 levels');
  rcon('save-off');
  const disabled=turn('Save while native saving is disabled');
  const disabledResult=await disabled.ingress.proposeOperation({operation:'world.save',parameters:{}});
  assert.notEqual(disabledResult.status,'recorded');disabled.end();
  const disabledRequest={version:1,nonce:randomBytes(16).toString('hex'),target,operation:'world.save',arguments:{}};
  const disabledSnapshot=direct('inspect',disabledRequest).snapshot,disabledId=randomBytes(32).toString('hex');
  assert.equal(direct('apply',{...disabledRequest,expected:disabledSnapshot,operationId:disabledId,
    admissionDeadline:Date.now()+900}).status,'rejected');
  assert.equal(existsSync(join(root,'state',disabledId+'.json')),false);
  rcon('save-on');
  const submitted=await submit();
  const effectDone=new Promise(resolve=>listeners.set('save_effect_done',resolve)),work=service.runNext();
  await effectDone;
  const status=await service.status(submitted.id,turn('Check save status').authority);assert.equal(status.state,'admitted');
  const result=await work;assert.equal(result.state,'verified');
  const observed=result.result.result.evidence.observation;
  assert.equal(observed.metadataVerified,true);assert.equal(observed.allChunksIndependentlyVerified,false);
  assert.ok(observed.chunkWitnesses.some(row=>row.dimension==='minecraft:overworld'));
  assert.ok(observed.chunkWitnesses.some(row=>row.dimension==='minecraft:the_nether'));
  assert.ok(observed.chunkWitnesses.every(row=>row.verified&&row.liveBlockHash===row.savedBlockHash));
  assert.equal(await service.runNext(),undefined);
  await crashRestart();
  assert.match(rcon('execute if block 8 69 8 minecraft:gold_block run list'),/players online/);
  assert.match(rcon('execute in minecraft:the_nether if block 1 69 1 minecraft:diamond_block run list'),/players online/);
  assert.match(rcon('experience query AdminFixture levels'),/17 experience levels/);
  evidence.push({case:'service-owned save after source end, independent samples and abrupt server crash',
    state:'verified',parentStatusDuringBlockedChild:'admitted',savingDisabledRefused:true,nativeNoSaveNotOverridden:true,metadataVerified:true,
    independentChunkWitnesses:observed.chunkWitnesses,allChunksIndependentlyVerified:false,
    abruptCrashWithoutSecondGracefulSave:true,overworldGoldBlockPersisted:true,netherDiamondBlockPersisted:true,playerLevelPersisted:17});
  const denied=await submit();posting=false;
  assert.equal((await service.runNext()).state,'failed');
  posting=true;assert.equal((await service.status(denied.id,turn('Check denied save').authority)).state,'failed');
  rcon('setblock 8 69 8 minecraft:emerald_block');rcon('experience set AdminFixture 23 levels');
  writeFileSync(join(root,'hold-after-save'),'fault injection',{mode:0o600});
  const uncertain=await submit();
  const saved=new Promise(resolve=>listeners.set('save_effect_done',resolve)),uncertainWork=service.runNext();
  const child=await saved;process.kill(child.pid,'SIGKILL');
  assert.equal((await uncertainWork).state,'unknown');assert.equal(service.activeCount,0);
  const payload=JSON.parse(readFileSync(join(root,'last-save-request.json'),'utf8'));
  assert.equal(JSON.parse(readFileSync(join(root,'state',uncertain.id+'.json'),'utf8')).state,'verified');
  const independent=inspect().observation;assert.equal(independent.metadataVerified,true);
  assert.ok(independent.chunkWitnesses.every(row=>row.verified));
  journal.recoverInterrupted();jobs.close();jobs=new MaintenanceJobs(jobOptions);service=owner();
  assert.equal((await service.status(uncertain.id,turn('Check uncertain save').authority)).state,'unknown');
  assert.equal(await service.runNext(),undefined);
  const beforeDuplicate=inspect().snapshot.state.revision;
  assert.equal(direct('apply',{...payload,nonce:randomBytes(16).toString('hex')}).status,'recorded');
  assert.equal(inspect().snapshot.state.revision,beforeDuplicate);
  await crashRestart();
  assert.match(rcon('execute if block 8 69 8 minecraft:emerald_block run list'),/players online/);
  assert.match(rcon('experience query AdminFixture levels'),/23 experience levels/);
  const afterCrashRevision=inspect().snapshot.state.revision;
  assert.equal(direct('apply',{...payload,nonce:randomBytes(16).toString('hex')}).status,'recorded');
  assert.equal(inspect().snapshot.state.revision,afterCrashRevision);
  evidence.push({case:'revocation and worker kill after native flush; reopen and abrupt crash recovery',
    revokedQueuedSaveRefused:true,nodeJob:'unknown',nativeLedger:'verified',unknownLaneBlocked:true,
    replayActions:0,nativeSaveRevisionUnchangedByDuplicate:true,abruptCrashWithoutGracefulSave:true,
    emeraldBlockPersisted:true,playerLevelPersisted:23});
  console.log(JSON.stringify({method:'service-owned fixed world-save worker with independent read-only region witnesses',
    genuineDiscord:false,authenticatedMinecraftClients:false,productionMutationsEnabled:false,
    productionRemoteWorldSaveQualified:false,permissionFixtureReads:reads,evidence},null,2));
}finally{assert.equal(service.activeCount,0);jobs.close();scheduler.close();receipts.close();journal.close()}
