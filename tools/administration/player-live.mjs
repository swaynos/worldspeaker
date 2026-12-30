// Isolated real ServerPlayer/Inventory fixture; not authenticated multiplayer.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFileSync,statSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {randomBytes} from 'node:crypto';
import {inflateRawSync} from 'node:zlib';
import {setTimeout} from 'node:timers/promises';
import {AdministrativeJournal} from '../../companion/src/administration/journal.mjs';
import {AdministrativeExecutor} from '../../companion/src/administration/execution.mjs';
import {createPlayerMutationHandlers} from '../../companion/src/administration/player-handler.mjs';
import {dockerPlayerMutationTransport} from '../../companion/src/administration/whitelist-handler.mjs';
import {planExperience,sameExperience} from '../../companion/src/administration/experience-plan.mjs';
import {desiredRespawn,sameRespawn,sameSpawnPosition} from '../../companion/src/administration/spawn-plan.mjs';

const root=process.env.WS_WHITELIST_FIXTURE,container=process.env.WS_WHITELIST_CONTAINER;
const target={server:'VoiceSurvival',worldId:process.env.WS_WHITELIST_WORLD};
if(!root||!/^WorldspeakerPlayerFixture-[0-9a-f]{12}$/.test(container??''))
  throw Error('Disposable player fixture required');
const actor={platform:'discord',guild:'1000000000000000001',channel:'2000000000000000001',
  sender:'323456789012345678',message:'423456789012345678'};
const authority={origin:actor,assertCurrent(){},async authorize(){}};
const rcon=command=>execFileSync('docker',['exec',container,'rcon-cli',command],{encoding:'utf8',timeout:5000}).trim();
const observe=()=>{
  const text=rcon('wsplayerfixture inspect');
  assert.ok(text.startsWith('WSFIXTURE:'));
  return JSON.parse(text.slice('WSFIXTURE:'.length));
};
let applyCalls=0,loseNextAck=false,lastPayload,raceNext=false;
const trace=[];
const direct=dockerPlayerMutationTransport(container);
const transportBase=dockerPlayerMutationTransport(container,(program,args,options)=>{
  if(args[3].startsWith('wsplayer apply ')){
    applyCalls++;
    const token=args[3].split(' ')[2];
    lastPayload=JSON.parse((token.startsWith('z_')?inflateRawSync(Buffer.from(token.slice(2),'base64url'),
      {maxOutputLength:4096}):Buffer.from(token,'base64url')).toString());
    if(raceNext){raceNext=false;rcon('gamemode spectator AdminFixture')}
    let output;
    try{output=execFileSync(program,args,options)}
    catch(error){
      trace.push({operation:lastPayload.operation,transportFailure:true,status:error.status,code:error.code,
        signal:error.signal,stdout:String(error.stdout??'').slice(0,500),
        stderr:String(error.stderr??'').replace(/password[^\n]*/gi,'password [redacted]').slice(0,500)});
      throw error;
    }
    const match=/WSADMIN1:([A-Za-z0-9_-]+)/.exec(output);
    if(match)trace.push({operation:lastPayload.operation,expected:lastPayload.expected,
      response:JSON.parse(Buffer.from(match[1],'base64url').toString())});
    if(loseNextAck){loseNextAck=false;throw Error('Deliberately lost acknowledgement')}
    return output;
  }
  return execFileSync(program,args,options);
});
const transport=(action,request)=>{
  try{
    const response=transportBase(action,request);
    if(request.operation.startsWith('player.effect')&&action==='inspect')
      trace.push({action,operation:request.operation,snapshot:response.snapshot,observation:response.observation});
    return response;
  }
  catch(error){
    trace.push({action,operation:request.operation,handlerTransportError:error.name,
      detail:String(error.message).split('\n')[0].slice(0,180)});
    throw error;
  }
};
const handlers=createPlayerMutationHandlers({target,dataDirectory:join(root,'data'),transport});
let journal=new AdministrativeJournal(join(root,'player-operations.sqlite'));
const executor=()=>new AdministrativeExecutor({journal,target,handlers,mutationsEnabled:true,timeoutMillis:60000});
let engine=executor();
const evidence=[];
const proposal=(operation,parameters,slot)=>engine.propose({origin:actor,slot,operation,
  parameters:{player:'AdminFixture',...parameters}},authority);
async function execute(operation,parameters,slot){
  const plan=await proposal(operation,parameters,slot);
  return {plan,result:await engine.execute(plan.id,authority)};
}
try{
  for(const [index,mode] of ['creative','adventure','spectator','survival'].entries()){
    const {result}=await execute('player.gamemode',{mode},index);
    assert.equal(result.state,'verified');assert.equal(observe().mode,mode);
    const vanilla=rcon('data get entity AdminFixture playerGameType');
    assert.match(vanilla,new RegExp(String(({survival:0,creative:1,adventure:2,spectator:3})[mode])+'$'));
    evidence.push({case:'player.gamemode',mode,journalState:result.state,vanilla,
      persistedMode:result.result.evidence.observation.persistedGameMode});
  }
  assert.equal(observe().diamonds,0);
  const grant=await execute('inventory.give',{item:'minecraft:diamond',count:16},4);
  assert.equal(grant.result.state,'verified');assert.equal(observe().diamonds,16);
  const vanillaInventory=rcon('data get entity AdminFixture Inventory');
  assert.match(vanillaInventory,/minecraft:diamond/);
  const calls=applyCalls;
  assert.equal((await engine.execute(grant.plan.id,authority)).duplicate,true);
  assert.equal(applyCalls,calls);assert.equal(observe().diamonds,16);
  evidence.push({case:'inventory.give',count:16,journalState:'verified',liveDiamonds:16,
    persistedDiamonds:grant.result.result.evidence.observation.persistedMatchingCount,
    vanilla:vanillaInventory,duplicateDispatched:false});

  const merge=await execute('inventory.give',{item:'minecraft:diamond',count:60},5);
  assert.equal(merge.result.state,'verified');assert.equal(observe().diamonds,76);
  evidence.push({case:'stack merge and overflow',liveDiamonds:76,
    persistedDiamonds:merge.result.result.evidence.observation.persistedMatchingCount});
  await assert.rejects(proposal('inventory.give',{item:'example:not_registered',count:1},6),/unavailable/);
  assert.equal(observe().diamonds,76);
  rcon('wsplayerfixture fill');
  const beforeFull=applyCalls;
  await assert.rejects(proposal('inventory.give',{item:'minecraft:diamond',count:16},7),/unavailable/);
  assert.equal(applyCalls,beforeFull);assert.equal(observe().diamonds,0);
  evidence.push({case:'unknown item and full inventory',rejected:true,additionalFullInventoryDispatches:0});
  rcon('wsplayerfixture clear');

  const stale=await proposal('inventory.give',{item:'minecraft:diamond',count:16},8);
  rcon('gamemode creative AdminFixture');
  assert.equal((await engine.execute(stale.id,authority)).state,'failed');
  assert.equal(observe().diamonds,0);
  const race=await proposal('inventory.give',{item:'minecraft:diamond',count:16},9);
  raceNext=true;
  assert.equal((await engine.execute(race.id,authority)).state,'unknown');
  assert.equal(observe().diamonds,0);
  assert.throws(()=>statSync(join(root,'state',race.id+'.json')),/ENOENT/);
  evidence.push({case:'stale proposal and server-thread race',itemsGranted:0,originalServerLedgerCreated:false});
  rcon('gamemode creative AdminFixture');
  rcon('save-all flush');

  const uncertain=await proposal('inventory.give',{item:'minecraft:diamond',count:16},10);
  loseNextAck=true;
  assert.equal((await engine.execute(uncertain.id,authority)).state,'unknown');
  assert.equal(observe().diamonds,16);
  const payload=structuredClone(lastPayload),ledgerPath=join(root,'state',uncertain.id+'.json');
  const ledger=readFileSync(ledgerPath,'utf8');assert.equal(JSON.parse(ledger).state,'verified');
  journal.close();journal=new AdministrativeJournal(join(root,'player-operations.sqlite'));journal.recoverInterrupted();engine=executor();
  const prior=applyCalls;
  assert.equal((await engine.execute(uncertain.id,authority)).duplicate,true);
  assert.equal(applyCalls,prior);
  assert.equal(direct('apply',{...payload,nonce:randomBytes(16).toString('hex')}).status,'recorded');
  assert.equal(observe().diamonds,16);assert.equal(readFileSync(ledgerPath,'utf8'),ledger);
  evidence.push({case:'lost acknowledgement, journal reopen and server retry',journalState:'unknown',
    liveDiamonds:16,serverLedgerState:'verified',duplicateServerStatus:'recorded'});

  execFileSync('docker',['restart','--time','120',container],{timeout:150000,stdio:'pipe'});
  let observed;
  const deadline=Date.now()+90000;
  while(Date.now()<deadline){
    try{observed=observe();if(observed.mode==='creative')break}catch{}
    await setTimeout(250);
  }
  assert.equal(observed?.mode,'creative');assert.equal(observed.diamonds,16);
  assert.equal(direct('apply',{...payload,nonce:randomBytes(16).toString('hex')}).status,'recorded');
  assert.equal(observe().diamonds,16);
  const afterRestart=await execute('inventory.give',{item:'minecraft:diamond',count:8},11);
  assert.equal(afterRestart.result.state,'verified');assert.equal(observe().diamonds,24);
  evidence.push({case:'Minecraft restart persistence and fresh grant',restoredGameMode:observed.mode,
    restoredDiamonds:16,afterFreshGrant:24,persistedDiamonds:afterRestart.result.result.evidence.observation.persistedMatchingCount});
  let event=423456789012349000n;
  const nativeActor=()=>({...authority,origin:{...actor,message:String(++event)}});
  async function destructive(operation,parameters){
    const requesting=nativeActor(),confirming=nativeActor();
    const plan=await engine.propose({origin:requesting.origin,slot:0,operation,
      parameters:{player:'AdminFixture',...parameters}},requesting);
    assert.equal(plan.state,'awaiting_confirmation');
    const before=applyCalls;
    await assert.rejects(engine.execute(plan.id,requesting));assert.equal(applyCalls,before);
    await engine.confirm(plan.id,'yes',confirming);
    return {plan,confirming};
  }
  const removal=await destructive('inventory.remove',{item:'minecraft:diamond',count:7});
  const removed=await engine.execute(removal.plan.id,removal.confirming);
  assert.equal(removed.state,'verified');assert.equal(observe().diamonds,17);
  assert.equal(removed.result.evidence.observation.mainInventoryRevision,
    removed.result.evidence.observation.persistedMainInventoryRevision);
  await assert.rejects(proposal('inventory.remove',{item:'minecraft:diamond',count:18},12),/unavailable/);
  const staleRemoval=await destructive('inventory.remove',{item:'minecraft:diamond',count:3});
  rcon('give AdminFixture minecraft:diamond 1');rcon('save-all flush');
  assert.equal((await engine.execute(staleRemoval.plan.id,staleRemoval.confirming)).state,'failed');
  assert.equal(observe().diamonds,18);
  const uncertainRemoval=await destructive('inventory.remove',{item:'minecraft:diamond',count:5});
  loseNextAck=true;
  assert.equal((await engine.execute(uncertainRemoval.plan.id,uncertainRemoval.confirming)).state,'unknown');
  assert.equal(observe().diamonds,13);
  const removalPayload=structuredClone(lastPayload);
  assert.equal(JSON.parse(readFileSync(join(root,'state',uncertainRemoval.plan.id+'.json'),'utf8')).state,'verified');
  journal.close();journal=new AdministrativeJournal(join(root,'player-operations.sqlite'));journal.recoverInterrupted();engine=executor();
  const beforeRetry=applyCalls;
  assert.equal((await engine.execute(uncertainRemoval.plan.id,uncertainRemoval.confirming)).duplicate,true);
  assert.equal(applyCalls,beforeRetry);assert.equal(observe().diamonds,13);
  assert.equal(direct('apply',{...removalPayload,nonce:randomBytes(16).toString('hex')}).status,'recorded');
  assert.equal(observe().diamonds,13);
  rcon('give AdminFixture minecraft:diamond[minecraft:custom_name="Keepsake"] 1');
  rcon('give AdminFixture minecraft:stone 2');rcon('save-all flush');
  const componentRemoval=await destructive('inventory.remove',{item:'minecraft:diamond',count:1});
  assert.equal((await engine.execute(componentRemoval.plan.id,componentRemoval.confirming)).state,'verified');
  assert.equal(observe().diamonds,13);
  const preserved=rcon('data get entity AdminFixture Inventory');
  assert.match(preserved,/Keepsake/);assert.match(preserved,/minecraft:stone/);
  evidence.push({case:'confirmed exact removal, persisted slot plan, stale state and no-replay recovery',
    scope:'main_36',firstRemoval:7,afterFirstRemoval:17,partialRemovalRefused:true,staleRemovalRefused:true,
    lostAckState:'unknown',lostAckObservedRemoved:5,reopenReplayDispatches:0,componentModifiedDiamondPreserved:true,
    unrelatedStonePreserved:true});
  const clearing=await destructive('inventory.clear',{});
  const cleared=await engine.execute(clearing.plan.id,clearing.confirming);
  assert.equal(cleared.state,'verified');assert.equal(observe().diamonds,0);
  const empty=rcon('data get entity AdminFixture Inventory');assert.match(empty,/\[\]$/);
  const clearCalls=applyCalls;
  assert.equal((await engine.execute(clearing.plan.id,clearing.confirming)).duplicate,true);assert.equal(applyCalls,clearCalls);
  evidence.push({case:'confirmed main-inventory clear',scope:'main_36',state:'verified',vanillaInventory:empty,
    persistedRevision:cleared.result.evidence.observation.persistedMainInventoryRevision,duplicateDispatched:false});
  const newGrantActor=nativeActor(),newGrant=await engine.propose({origin:newGrantActor.origin,slot:0,operation:'inventory.give',
    parameters:{player:'AdminFixture',item:'minecraft:diamond',count:4}},newGrantActor);
  assert.equal((await engine.execute(newGrant.id,newGrantActor)).state,'verified');
  const uncertainClear=await destructive('inventory.clear',{});
  loseNextAck=true;
  assert.equal((await engine.execute(uncertainClear.plan.id,uncertainClear.confirming)).state,'unknown');
  assert.equal(observe().diamonds,0);
  const clearPayload=structuredClone(lastPayload);
  assert.equal(JSON.parse(readFileSync(join(root,'state',uncertainClear.plan.id+'.json'),'utf8')).state,'verified');
  journal.close();journal=new AdministrativeJournal(join(root,'player-operations.sqlite'));journal.recoverInterrupted();engine=executor();
  const clearRetry=applyCalls;
  assert.equal((await engine.execute(uncertainClear.plan.id,uncertainClear.confirming)).duplicate,true);
  assert.equal(applyCalls,clearRetry);
  assert.equal(direct('apply',{...clearPayload,nonce:randomBytes(16).toString('hex')}).status,'recorded');
  execFileSync('docker',['restart','--time','120',container],{timeout:150000,stdio:'pipe'});
  let restartedClear;
  const clearDeadline=Date.now()+90000;
  while(Date.now()<clearDeadline){
    try{restartedClear=observe();break}catch{}
    await setTimeout(250);
  }
  assert.equal(restartedClear?.diamonds,0);
  const afterClearRestart=direct('inspect',Object.fromEntries(
    ['version','target','profile','operation','arguments'].map(key=>[key,clearPayload[key]])
      .concat([['nonce',randomBytes(16).toString('hex')]])));
  assert.equal(afterClearRestart.snapshot.state.mainInventoryRevision,
    afterClearRestart.snapshot.state.persistedMainInventoryRevision);
  assert.equal(afterClearRestart.snapshot.state.mainInventoryRevision,cleared.result.evidence.observation.mainInventoryRevision);
  evidence.push({case:'clear lost acknowledgement, native deduplication and actual Minecraft restart',
    journalState:'unknown',serverLedgerState:'verified',reopenReplayDispatches:0,nativeDuplicateStatus:'recorded',
    restartedDiamonds:0,independentSavedEmpty:true});
  const xpInspect=(operation='player.experience.add',parameters={amount:0,unit:'points'})=>direct('inspect',{
    version:1,nonce:randomBytes(16).toString('hex'),target,profile:clearPayload.profile,operation,
    arguments:{player:'AdminFixture',...parameters}}).snapshot.state;
  async function xpProposal(operation,parameters){
    const requesting=nativeActor();
    const plan=await engine.propose({origin:requesting.origin,slot:0,operation,
      parameters:{player:'AdminFixture',...parameters}},requesting);
    if(operation.endsWith('.set')){
      assert.equal(plan.state,'awaiting_confirmation');
      const count=applyCalls;await assert.rejects(engine.execute(plan.id,requesting));assert.equal(applyCalls,count);
      const confirming=nativeActor();await engine.confirm(plan.id,'yes',confirming);
      return {plan,authority:confirming};
    }
    return {plan,authority:requesting};
  }
  async function xpExecute(operation,parameters){
    const before=xpInspect().experience,prepared=await xpProposal(operation,parameters);
    const result=await engine.execute(prepared.plan.id,prepared.authority);assert.equal(result.state,'verified');
    const after=xpInspect();
    assert.ok(sameExperience(planExperience(before,operation,parameters),after.experience));
    assert.ok(sameExperience(after.experience,after.persistedExperience));
    evidence.push({case:operation,parameters,before,after:after.experience,persistedExact:true,
      vanillaLevels:rcon('experience query AdminFixture levels'),vanillaPoints:rcon('experience query AdminFixture points')});
    return prepared;
  }
  await xpExecute('player.experience.add',{amount:7,unit:'points'});
  await xpExecute('player.experience.add',{amount:14,unit:'levels'});
  await xpExecute('player.experience.add',{amount:38,unit:'points'});
  await xpExecute('player.experience.set',{amount:30,unit:'levels'});
  await xpExecute('player.experience.set',{amount:3,unit:'points'});
  const boundsCalls=applyCalls;
  for(const parameters of [{amount:112,unit:'points'},{amount:10001,unit:'levels'}]){
    const boundsActor=nativeActor();
    await assert.rejects(engine.propose({origin:boundsActor.origin,slot:0,operation:'player.experience.set',
      parameters:{player:'AdminFixture',...parameters}},boundsActor),/unavailable/);
  }
  assert.equal(applyCalls,boundsCalls);
  const staleXp=await xpProposal('player.experience.set',{amount:2,unit:'points'});
  rcon('experience add AdminFixture 1 points');rcon('save-all flush');
  assert.equal((await engine.execute(staleXp.plan.id,staleXp.authority)).state,'failed');
  let xpObserved;
  const uncertainXpCases=[];
  for(const [operation,parameters] of [
    ['player.experience.add',{amount:10,unit:'points'}],
    ['player.experience.set',{amount:5,unit:'levels'}]
  ]){
    const lostXp=await xpProposal(operation,parameters),xpBeforeLost=xpInspect().experience;loseNextAck=true;
    assert.equal((await engine.execute(lostXp.plan.id,lostXp.authority)).state,'unknown');
    const xpPayload=structuredClone(lastPayload);xpObserved=xpInspect().experience;
    assert.ok(sameExperience(planExperience(xpBeforeLost,operation,parameters),xpObserved));
    assert.equal(JSON.parse(readFileSync(join(root,'state',lostXp.plan.id+'.json'),'utf8')).state,'verified');
    journal.close();journal=new AdministrativeJournal(join(root,'player-operations.sqlite'));journal.recoverInterrupted();engine=executor();
    const xpRetry=applyCalls;
    assert.equal((await engine.execute(lostXp.plan.id,lostXp.authority)).duplicate,true);assert.equal(applyCalls,xpRetry);
    assert.equal(direct('apply',{...xpPayload,nonce:randomBytes(16).toString('hex')}).status,'recorded');
    assert.ok(sameExperience(xpObserved,xpInspect().experience));
    uncertainXpCases.push({operation,journalState:'unknown',serverLedgerState:'verified',reopenReplayDispatches:0});
  }
  execFileSync('docker',['restart','--time','120',container],{timeout:150000,stdio:'pipe'});
  let restoredXp;
  const xpDeadline=Date.now()+90000;
  while(Date.now()<xpDeadline){
    try{restoredXp=xpInspect();break}catch{}
    await setTimeout(250);
  }
  assert.ok(restoredXp&&sameExperience(xpObserved,restoredXp.experience)&&
    sameExperience(restoredXp.experience,restoredXp.persistedExperience));
  evidence.push({case:'XP bounds, stale state, lost acknowledgment, deduplication and actual restart',
    boundsRefusedBeforeDispatch:true,staleReplacementRefused:true,journalState:'unknown',serverLedgerState:'verified',
    reopenReplayDispatches:0,nativeDuplicateStatus:'recorded',uncertainXpCases,
    restartedExperience:restoredXp.experience,persistedExact:true});
  rcon('wsplayerfixture tickplayers');
  const effectInspect=()=>direct('inspect',{version:1,nonce:randomBytes(16).toString('hex'),target,
    profile:clearPayload.profile,operation:'player.effect.clear',arguments:{player:'AdminFixture'}});
  const effectArgs=(effect,hideParticles=false)=>({effect,durationSeconds:120,amplifier:1,hideParticles});
  async function effectExecute(operation,parameters){
    const prepared=await destructive(operation,parameters),result=await engine.execute(prepared.plan.id,prepared.confirming);
    assert.equal(result.state,'verified');return {prepared,result};
  }
  await effectExecute('player.effect.apply',effectArgs('minecraft:speed'));
  await effectExecute('player.effect.apply',effectArgs('minecraft:night_vision',true));
  const appliedEffects=effectInspect();
  assert.deepEqual(appliedEffects.observation.live.map(row=>row.effect),['minecraft:night_vision','minecraft:speed']);
  assert.equal(appliedEffects.observation.saved.length,2);
  const negativeEffects=applyCalls;
  for(const parameters of [effectArgs('minecraft:speed'),effectArgs('example:not_registered'),effectArgs('minecraft:instant_health'),
    {...effectArgs('minecraft:haste'),durationSeconds:1201},{...effectArgs('minecraft:haste'),amplifier:5}]){
    const requesting=nativeActor();
    await assert.rejects(engine.propose({origin:requesting.origin,slot:0,operation:'player.effect.apply',
      parameters:{player:'AdminFixture',...parameters}},requesting));
  }
  assert.equal(applyCalls,negativeEffects);
  await effectExecute('player.effect.clear',{effect:'minecraft:speed'});
  assert.deepEqual(effectInspect().observation.live.map(row=>row.effect),['minecraft:night_vision']);
  const staleEffect=await destructive('player.effect.clear',{effect:'minecraft:night_vision'});
  rcon('effect give AdminFixture minecraft:slowness 120 0');rcon('save-all flush');
  assert.equal((await engine.execute(staleEffect.plan.id,staleEffect.confirming)).state,'failed');
  const uncertainEffects=[];
  let lastEffectPayload;
  for(const [operation,parameters] of [
    ['player.effect.apply',effectArgs('minecraft:jump_boost')],
    ['player.effect.clear',{effect:'minecraft:jump_boost'}]
  ]){
    const prepared=await destructive(operation,parameters);loseNextAck=true;
    assert.equal((await engine.execute(prepared.plan.id,prepared.confirming)).state,'unknown');
    lastEffectPayload=structuredClone(lastPayload);
    assert.equal(JSON.parse(readFileSync(join(root,'state',prepared.plan.id+'.json'),'utf8')).state,'verified');
    const inspected=effectInspect();
    assert.equal(inspected.observation.live.some(row=>row.effect==='minecraft:jump_boost'),operation.endsWith('.apply'));
    journal.close();journal=new AdministrativeJournal(join(root,'player-operations.sqlite'));journal.recoverInterrupted();engine=executor();
    const prior=applyCalls;
    assert.equal((await engine.execute(prepared.plan.id,prepared.confirming)).duplicate,true);assert.equal(applyCalls,prior);
    assert.equal(direct('apply',{...lastEffectPayload,nonce:randomBytes(16).toString('hex')}).status,'recorded');
    uncertainEffects.push({operation,nodeState:'unknown',nativeState:'verified',reopenRedispatches:0});
  }
  await effectExecute('player.effect.clear',{});
  assert.deepEqual(effectInspect().observation.live,[]);assert.deepEqual(effectInspect().observation.saved,[]);
  await effectExecute('player.effect.apply',effectArgs('minecraft:speed'));
  const beforeEffectRestart=effectInspect().observation.live[0];
  execFileSync('docker',['restart','--time','120',container],{timeout:150000,stdio:'pipe'});
  let effectsRestored;
  const effectDeadline=Date.now()+90000;
  while(Date.now()<effectDeadline){
    try{effectsRestored=effectInspect();break}catch{}
    await setTimeout(250);
  }
  assert.equal(effectsRestored?.observation.live.length,1);
  const restoredEffect=effectsRestored.observation.live[0],savedEffect=effectsRestored.observation.saved[0];
  assert.equal(restoredEffect.effect,'minecraft:speed');assert.equal(restoredEffect.amplifier,1);
  assert.ok(restoredEffect.durationTicks>0&&restoredEffect.durationTicks<=beforeEffectRestart.durationTicks);
  assert.equal(savedEffect.effect,restoredEffect.effect);assert.ok(savedEffect.durationTicks>=restoredEffect.durationTicks);
  assert.equal(direct('apply',{...lastEffectPayload,nonce:randomBytes(16).toString('hex')}).status,'recorded');
  evidence.push({case:'confirmed persistent effects, registry/bounds, clear and no-replay recovery',
    appliedEffects:appliedEffects.observation.live.map(row=>({effect:row.effect,amplifier:row.amplifier,visible:row.visible})),
    registryUnknownRefused:true,instantEffectRefused:true,implicitMergeRefused:true,boundsRefusedBeforeDispatch:true,
    targetedClearPreservedOtherEffect:true,staleClearRefused:true,clearAllLiveAndSavedEmpty:true,uncertainEffects,
    actualRestartPersisted:restoredEffect,savedAfterRestart:savedEffect,postRestartNativeDuplicate:'recorded'});
  const spawnArgs=(dimension='minecraft:overworld',position={x:8,y:70,z:8})=>({dimension,position});
  const spawnInspect=(parameters=spawnArgs())=>direct('inspect',{version:1,nonce:randomBytes(16).toString('hex'),target,
    profile:clearPayload.profile,operation:'player.spawn.set',arguments:{player:'AdminFixture',...parameters}}).snapshot.state;
  const spawnSource=spawnInspect().spawnSourcePosition;
  async function spawnExecute(parameters){
    const prepared=await destructive('player.spawn.set',parameters);
    const result=await engine.execute(prepared.plan.id,prepared.confirming);assert.equal(result.state,'verified');
    const after=spawnInspect(parameters);
    assert.ok(sameRespawn(after.respawn,desiredRespawn(parameters))&&sameRespawn(after.respawn,after.persistedRespawn));
    assert.ok(sameSpawnPosition(spawnSource,after.spawnSourcePosition));
    return after;
  }
  const firstSpawn=await spawnExecute(spawnArgs());
  const spawnBeforeNegative=applyCalls;
  for(const parameters of [
    spawnArgs('example:not_loaded'),spawnArgs('minecraft:overworld',{x:8.5,y:70,z:8}),
    spawnArgs('minecraft:overworld',{x:8,y:10000,z:8}),spawnArgs('minecraft:overworld',{x:10000000,y:70,z:10000000})
  ]){
    const requesting=nativeActor();
    await assert.rejects(engine.propose({origin:requesting.origin,slot:0,operation:'player.spawn.set',
      parameters:{player:'AdminFixture',...parameters}},requesting));
  }
  rcon('worldborder set 16');
  const borderActor=nativeActor();
  await assert.rejects(engine.propose({origin:borderActor.origin,slot:0,operation:'player.spawn.set',
    parameters:{player:'AdminFixture',...spawnArgs('minecraft:overworld',{x:12,y:70,z:12})}},borderActor));
  rcon('worldborder set 59999968');
  assert.equal(applyCalls,spawnBeforeNegative);
  rcon('execute in minecraft:the_nether run forceload add 0 0');
  const netherArgs=spawnArgs('minecraft:the_nether',{x:1,y:70,z:1}),netherDeadline=Date.now()+30000;
  let netherLoaded=false;
  while(Date.now()<netherDeadline){
    try{spawnInspect(netherArgs);netherLoaded=true;break}catch{}
    await setTimeout(100);
  }
  assert.equal(netherLoaded,true);
  const netherSpawn=await spawnExecute(netherArgs);
  const staleSpawn=await destructive('player.spawn.set',spawnArgs());
  rcon('spawnpoint AdminFixture 2 70 2');rcon('save-all flush');
  assert.equal((await engine.execute(staleSpawn.plan.id,staleSpawn.confirming)).state,'failed');
  const lostSpawnArgs=spawnArgs('minecraft:overworld',{x:12,y:70,z:12});
  const lostSpawn=await destructive('player.spawn.set',lostSpawnArgs);loseNextAck=true;
  assert.equal((await engine.execute(lostSpawn.plan.id,lostSpawn.confirming)).state,'unknown');
  const spawnPayload=structuredClone(lastPayload),persistedSpawn=spawnInspect(lostSpawnArgs);
  assert.ok(sameRespawn(persistedSpawn.respawn,desiredRespawn(lostSpawnArgs))&&
    sameRespawn(persistedSpawn.respawn,persistedSpawn.persistedRespawn));
  assert.equal(JSON.parse(readFileSync(join(root,'state',lostSpawn.plan.id+'.json'),'utf8')).state,'verified');
  journal.close();journal=new AdministrativeJournal(join(root,'player-operations.sqlite'));journal.recoverInterrupted();engine=executor();
  const spawnRetry=applyCalls;
  assert.equal((await engine.execute(lostSpawn.plan.id,lostSpawn.confirming)).duplicate,true);assert.equal(applyCalls,spawnRetry);
  assert.equal(direct('apply',{...spawnPayload,nonce:randomBytes(16).toString('hex')}).status,'recorded');
  const vanillaRespawn=rcon('data get entity AdminFixture respawn');
  execFileSync('docker',['restart','--time','120',container],{timeout:150000,stdio:'pipe'});
  let restoredSpawn;
  const spawnDeadline=Date.now()+90000;
  while(Date.now()<spawnDeadline){
    try{restoredSpawn=spawnInspect(lostSpawnArgs);break}catch{}
    await setTimeout(250);
  }
  assert.ok(restoredSpawn&&sameRespawn(restoredSpawn.respawn,desiredRespawn(lostSpawnArgs))&&
    sameRespawn(restoredSpawn.respawn,restoredSpawn.persistedRespawn));
  assert.ok(sameSpawnPosition(spawnSource,restoredSpawn.spawnSourcePosition));
  assert.equal(direct('apply',{...spawnPayload,nonce:randomBytes(16).toString('hex')}).status,'recorded');
  evidence.push({case:'confirmed player respawn configuration, bounds, stale state and no-replay restart recovery',
    overworld:firstSpawn.respawn,loadedNether:netherSpawn.respawn,unknownDimensionRefused:true,fractionalCoordinatesRefused:true,
    buildHeightRefused:true,unloadedChunkRefused:true,worldBorderRefused:true,staleReplacementRefused:true,
    nodeState:'unknown',nativeState:'verified',reopenRedispatches:0,postRestartNativeDuplicate:'recorded',
    vanillaRespawn,restartedRespawn:restoredSpawn.respawn,savedExact:true,playerNotTeleported:true,
    actualDeathRespawnTested:false});
  console.log(JSON.stringify({method:'isolated real ServerPlayer/Inventory, fixture connection; synthetic Discord authority',
    authenticatedClient:false,productionMutationsEnabled:false,container,worldId:target.worldId,evidence},null,2));
}finally{writeFileSync(join(root,'player-trace.json'),JSON.stringify(trace,null,2));journal.close()}
