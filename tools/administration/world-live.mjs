// Real game state, fixture-only players, synthetic Discord authority. No production mutation.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {join} from 'node:path';
import {readFileSync,statSync,writeFileSync} from 'node:fs';
import {inflateRawSync} from 'node:zlib';
import {randomBytes} from 'node:crypto';
import {setTimeout} from 'node:timers/promises';
import {AdministrativeJournal} from '../../companion/src/administration/journal.mjs';
import {AdministrativeExecutor} from '../../companion/src/administration/execution.mjs';
import {createTeleportHandlers} from '../../companion/src/administration/teleport-handler.mjs';
import {createWorldMutationHandlers} from '../../companion/src/administration/world-handler.mjs';
import {desiredWorldSpawn,sameWorldSpawn} from '../../companion/src/administration/world-spawn-handler.mjs';
import {dockerPlayerMutationTransport,dockerWorldMutationTransport} from '../../companion/src/administration/whitelist-handler.mjs';

const root=process.env.WS_WHITELIST_FIXTURE,container=process.env.WS_WHITELIST_CONTAINER;
const target={server:'VoiceSurvival',worldId:process.env.WS_WHITELIST_WORLD};
if(!root||!/^WorldspeakerPlayerFixture-[0-9a-f]{12}$/.test(container??''))throw Error('Disposable world fixture required');
const actor={platform:'discord',guild:'1000000000000000001',channel:'2000000000000000001',
  sender:'323456789012345678',message:'423456789012345780'};
const authority={origin:actor,assertCurrent(){},async authorize(){}};
const rcon=command=>execFileSync('docker',['exec',container,'rcon-cli',command],{encoding:'utf8',timeout:5000}).trim();
const observe=(kind='inspect')=>{
  const text=rcon('wsplayerfixture '+kind),prefix=kind==='world'?'WSWORLD:':'WSFIXTURE:';
  assert.ok(text.startsWith(prefix));return JSON.parse(text.slice(prefix.length));
};
const trace=[];
let dispatches=0,raceNext=false,loseNext=false,last;
const executeTransport=(program,args,options)=>{
  if(/^(wsplayer|wsworld) apply /.test(args[3])){
    dispatches++;
    const token=args[3].split(' ')[2];
    last=JSON.parse((token.startsWith('z_')?inflateRawSync(Buffer.from(token.slice(2),'base64url'),
      {maxOutputLength:4096}):Buffer.from(token,'base64url')).toString());
    if(raceNext){raceNext=false;rcon('tp OtherFixture 20 70 20')}
    const output=execFileSync(program,args,options);
    const match=/WSADMIN1:([A-Za-z0-9_-]+)/.exec(output);
    if(match)trace.push({operation:last.operation,response:JSON.parse(Buffer.from(match[1],'base64url').toString())});
    if(loseNext){loseNext=false;throw Error('Deliberately lost world acknowledgement')}
    return output;
  }
  return execFileSync(program,args,options);
};
const playerTransport=dockerPlayerMutationTransport(container,executeTransport);
const worldTransport=dockerWorldMutationTransport(container,executeTransport);
const directWorld=dockerWorldMutationTransport(container);
const handlers={...createTeleportHandlers({target,dataDirectory:join(root,'data'),transport:playerTransport}),
  ...createWorldMutationHandlers({target,transport:worldTransport})};
let journal=new AdministrativeJournal(join(root,'world-operations.sqlite'));
const executor=()=>new AdministrativeExecutor({journal,target,handlers,mutationsEnabled:true,timeoutMillis:60000});
let engine=executor();
const proposal=(operation,parameters,slot)=>engine.propose({origin:actor,slot,operation,parameters},authority);
const evidence=[];
try{
  let plan=await proposal('player.teleport',{player:'AdminFixture',dimension:'minecraft:overworld',
    position:{x:8,y:70,z:8}},0);
  let result=await engine.execute(plan.id,authority);
  assert.equal(result.state,'verified');assert.equal(observe().x,8);assert.equal(observe().z,8);
  assert.equal(result.result.evidence.observation.saved.x,8);
  evidence.push({case:'coordinate teleport',live:{x:8,y:70,z:8},saved:result.result.evidence.observation.saved,
    vanilla:rcon('data get entity AdminFixture Pos')});
  plan=await proposal('player.teleport_to_player',{player:'AdminFixture',destination:'OtherFixture'},1);
  result=await engine.execute(plan.id,authority);
  assert.equal(result.state,'verified');assert.equal(observe().x,12);assert.equal(observe().z,12);
  evidence.push({case:'teleport to another live player',x:observe().x,z:observe().z});

  plan=await proposal('player.teleport_to_player',{player:'AdminFixture',destination:'OtherFixture'},2);
  rcon('tp OtherFixture 16 70 16');
  const before=dispatches;
  assert.equal((await engine.execute(plan.id,authority)).state,'failed');
  assert.equal(dispatches,before);assert.equal(observe().x,12);
  evidence.push({case:'destination moved after proposal',additionalDispatches:0,sourceX:12});
  plan=await proposal('player.teleport_to_player',{player:'AdminFixture',destination:'OtherFixture'},3);
  raceNext=true;
  assert.equal((await engine.execute(plan.id,authority)).state,'unknown');
  assert.equal(observe().x,12);assert.throws(()=>statSync(join(root,'state',plan.id+'.json')),/ENOENT/);
  evidence.push({case:'destination moved during dispatch race',sourceX:12,serverLedgerCreated:false});
  for(const parameters of [
    {player:'AdminFixture',dimension:'example:missing',position:{x:0,y:70,z:0}},
    {player:'AdminFixture',dimension:'minecraft:overworld',position:{x:0,y:10000,z:0}},
    {player:'AdminFixture',dimension:'minecraft:overworld',position:{x:100000,y:70,z:100000}}
  ])await assert.rejects(proposal('player.teleport',parameters,4),/unavailable/);
  evidence.push({case:'unknown dimension, invalid height and unloaded destination',rejected:true});

  plan=await proposal('world.time.set',{dimension:'minecraft:overworld',ticks:1000},5);
  const clockBefore=observe('world').ticks;await setTimeout(200);
  assert.ok(observe('world').ticks>clockBefore);
  result=await engine.execute(plan.id,authority);
  assert.equal(result.state,'verified');
  evidence.push({case:'time set despite natural clock advancement',verifiedTicks:result.result.evidence.observation.ticks});
  plan=await proposal('world.time.set',{dimension:'minecraft:overworld',ticks:6000},6);
  rcon('wsplayerfixture settime');
  const beforeClock=dispatches;
  assert.equal((await engine.execute(plan.id,authority)).state,'failed');
  assert.equal(dispatches,beforeClock);
  evidence.push({case:'manual time change invalidates old request',additionalDispatches:0});

  for(const [index,weather] of ['clear','rain','thunder'].entries()){
    plan=await proposal('world.weather.set',{dimension:'minecraft:overworld',weather,durationSeconds:60},7+index);
    result=await engine.execute(plan.id,authority);assert.equal(result.state,'verified');
    assert.equal(observe('world').weather,weather);
    evidence.push({case:'world weather',weather,observation:result.result.evidence.observation});
  }
  plan=await proposal('world.weather.set',{dimension:'minecraft:overworld',weather:'clear',durationSeconds:60},10);
  rcon('weather thunder 180');
  const beforeWeather=dispatches;
  assert.equal((await engine.execute(plan.id,authority)).state,'failed');
  assert.equal(dispatches,beforeWeather);
  evidence.push({case:'same-weather command changes duration and invalidates request',additionalDispatches:0});
  await assert.rejects(proposal('world.weather.set',{dimension:'minecraft:the_nether',weather:'rain'},11),/unavailable/);

  plan=await proposal('world.time.set',{dimension:'minecraft:overworld',ticks:12345},12);
  loseNext=true;
  assert.equal((await engine.execute(plan.id,authority)).state,'unknown');
  const payload=structuredClone(last),calls=dispatches,ledgerPath=join(root,'state',plan.id+'.json');
  const ledger=readFileSync(ledgerPath,'utf8');
  assert.equal(JSON.parse(ledger).state,'verified');
  assert.equal((await engine.execute(plan.id,authority)).duplicate,true);assert.equal(dispatches,calls);
  assert.equal(directWorld('apply',{...payload,nonce:randomBytes(16).toString('hex')}).status,'recorded');
  assert.equal(readFileSync(ledgerPath,'utf8'),ledger);
  evidence.push({case:'lost time acknowledgement and duplicate retry',journalState:'unknown',serverLedgerState:'verified'});
  const prior=observe('world');
  execFileSync('docker',['restart','--time','120',container],{timeout:150000,stdio:'pipe'});
  let restored;
  const deadline=Date.now()+90000;
  while(Date.now()<deadline){
    try{restored=observe('world');if(restored.ticks>=12345)break}catch{}
    await setTimeout(250);
  }
  assert.ok(restored?.ticks>=12345);
  assert.ok(Math.abs(restored.ticks-(prior.ticks+restored.gameTime-prior.gameTime))<=1);
  assert.equal(restored.weather,'thunder');assert.equal(observe().x,12);
  assert.equal(directWorld('apply',{...payload,nonce:randomBytes(16).toString('hex')}).status,'recorded');
  evidence.push({case:'restart persistence',clock:restored,restoredPlayerX:observe().x,duplicateServerStatus:'recorded'});
  let event=423456789012359000n;
  const currentActor=()=>({...authority,origin:{...actor,message:String(++event)}});
  const difficultyInspect=()=>directWorld('inspect',{version:1,nonce:randomBytes(16).toString('hex'),target,
    operation:'world.difficulty.set',arguments:{difficulty:'normal'}}).snapshot.state;
  function refusedNativeDifficulty(){
    const request={version:1,nonce:randomBytes(16).toString('hex'),target,
      operation:'world.difficulty.set',arguments:{difficulty:'easy'}};
    const snapshot=directWorld('inspect',request).snapshot,operationId=randomBytes(32).toString('hex');
    const result=directWorld('apply',{...request,nonce:randomBytes(16).toString('hex'),expected:snapshot,
      operationId,admissionDeadline:Date.now()+900});
    assert.equal(result.status,'rejected');assert.throws(()=>statSync(join(root,'state',operationId+'.json')),/ENOENT/);
  }
  async function difficultyProposal(difficulty){
    const requesting=currentActor(),confirming=currentActor();
    const plan=await engine.propose({origin:requesting.origin,slot:0,operation:'world.difficulty.set',
      parameters:{difficulty}},requesting);
    assert.equal(plan.state,'awaiting_confirmation');const calls=dispatches;
    await assert.rejects(engine.execute(plan.id,requesting));assert.equal(dispatches,calls);
    await engine.confirm(plan.id,'yes',confirming);return {plan,confirming};
  }
  const modes=[];
  for(const difficulty of ['peaceful','easy','normal','hard']){
    const prepared=await difficultyProposal(difficulty);
    const outcome=await engine.execute(prepared.plan.id,prepared.confirming);assert.equal(outcome.state,'verified');
    const state=difficultyInspect();
    assert.equal(state.difficulty,difficulty);assert.equal(state.savedDifficulty,difficulty);
    assert.equal(state.configuredDifficulty,difficulty);assert.equal(state.cachedSettingsCurrent,true);
    assert.ok(Object.values(state.dimensions).every(value=>value===difficulty));
    modes.push({difficulty,savedExact:true,configuredExact:true,vanilla:rcon('difficulty')});
  }
  rcon('wsplayerfixture lockdifficulty');
  const lockActor=currentActor(),lockedCalls=dispatches;
  await assert.rejects(engine.propose({origin:lockActor.origin,slot:0,operation:'world.difficulty.set',
    parameters:{difficulty:'easy'}},lockActor));
  assert.equal(dispatches,lockedCalls);assert.equal(difficultyInspect().locked,true);
  refusedNativeDifficulty();
  rcon('wsplayerfixture unlockdifficulty');
  const propertiesPath=join(root,'data/server.properties'),originalProperties=readFileSync(propertiesPath,'utf8');
  const modifiedProperties=originalProperties+'\nworldspeaker_fixture_unmanaged=preserve-me\n';
  writeFileSync(propertiesPath,modifiedProperties);
  const externalActor=currentActor();
  await assert.rejects(engine.propose({origin:externalActor.origin,slot:0,operation:'world.difficulty.set',
    parameters:{difficulty:'easy'}},externalActor));
  assert.equal(difficultyInspect().cachedSettingsCurrent,false);refusedNativeDifficulty();
  assert.equal(readFileSync(propertiesPath,'utf8'),modifiedProperties);
  // Restore only the exact bytes changed by this disposable fixture.
  writeFileSync(propertiesPath,originalProperties);
  const stale=await difficultyProposal('easy');
  rcon('difficulty normal');rcon('difficulty hard');rcon('save-all flush');
  const staleCalls=dispatches;
  assert.equal((await engine.execute(stale.plan.id,stale.confirming)).state,'failed');
  assert.equal(dispatches,staleCalls);
  const uncertain=await difficultyProposal('easy');loseNext=true;
  assert.equal((await engine.execute(uncertain.plan.id,uncertain.confirming)).state,'unknown');
  const difficultyPayload=structuredClone(last),afterUnknown=difficultyInspect();
  assert.equal(afterUnknown.difficulty,'easy');assert.equal(afterUnknown.savedDifficulty,'easy');
  assert.equal(afterUnknown.configuredDifficulty,'easy');
  assert.equal(JSON.parse(readFileSync(join(root,'state',uncertain.plan.id+'.json'),'utf8')).state,'verified');
  journal.close();journal=new AdministrativeJournal(join(root,'world-operations.sqlite'));journal.recoverInterrupted();engine=executor();
  const replayCalls=dispatches;
  assert.equal((await engine.execute(uncertain.plan.id,uncertain.confirming)).duplicate,true);assert.equal(dispatches,replayCalls);
  assert.equal(directWorld('apply',{...difficultyPayload,nonce:randomBytes(16).toString('hex')}).status,'recorded');
  execFileSync('docker',['restart','--time','120',container],{timeout:150000,stdio:'pipe'});
  let difficultyRestored;
  const difficultyDeadline=Date.now()+90000;
  while(Date.now()<difficultyDeadline){
    try{difficultyRestored=difficultyInspect();break}catch{}
    await setTimeout(250);
  }
  assert.equal(difficultyRestored?.difficulty,'easy');assert.equal(difficultyRestored.savedDifficulty,'easy');
  assert.equal(difficultyRestored.configuredDifficulty,'easy');
  assert.equal(directWorld('apply',{...difficultyPayload,nonce:randomBytes(16).toString('hex')}).status,'recorded');
  evidence.push({case:'confirmed server-global difficulty, lock, ABA race and persisted no-replay recovery',
    modes,lockedMutationRefused:true,lockNotOverridden:true,nativeLockedAdmissionRefused:true,
    stalePropertiesCacheRefused:true,unmanagedExternalSettingNotOverwritten:true,nativeStaleCacheAdmissionRefused:true,
    abaRevisionRaceRefused:true,
    nodeState:'unknown',nativeState:'verified',reopenRedispatches:0,nativeDuplicate:'recorded',
    restartDifficulty:difficultyRestored.difficulty,restartSavedDifficulty:difficultyRestored.savedDifficulty,
    restartConfiguredDifficulty:difficultyRestored.configuredDifficulty,
    postRestartNativeDuplicate:'recorded',hardcoreWorldTested:false,productionEntrypointTested:false});
  const worldSpawnArgs=(dimension='minecraft:overworld',position={x:8,y:70,z:8})=>({dimension,position});
  const worldSpawnInspect=(parameters=worldSpawnArgs())=>directWorld('inspect',{
    version:1,nonce:randomBytes(16).toString('hex'),target,operation:'world.spawn.set',arguments:parameters}).snapshot.state;
  async function worldSpawnProposal(parameters){
    const requesting=currentActor(),confirming=currentActor();
    const plan=await engine.propose({origin:requesting.origin,slot:0,operation:'world.spawn.set',parameters},requesting);
    assert.equal(plan.state,'awaiting_confirmation');const calls=dispatches;
    await assert.rejects(engine.execute(plan.id,requesting));assert.equal(dispatches,calls);
    await engine.confirm(plan.id,'yes',confirming);return {plan,confirming};
  }
  async function worldSpawnExecute(parameters){
    const prepared=await worldSpawnProposal(parameters);
    assert.equal((await engine.execute(prepared.plan.id,prepared.confirming)).state,'verified');
    const state=worldSpawnInspect(parameters);
    for(const key of ['configuredSpawn','effectiveSpawn','savedSpawn'])
      assert.ok(sameWorldSpawn(state[key],desiredWorldSpawn(parameters)));
    return state;
  }
  const profiles=JSON.parse(readFileSync(join(root,'data/usercache.json'),'utf8'));
  const directPlayer=dockerPlayerMutationTransport(container);
  function playerSpawnObservations(){
    return ['AdminFixture','OtherFixture'].map(name=>{
      const cached=profiles.find(row=>row.name===name);
      const result=directPlayer('inspect',{version:1,nonce:randomBytes(16).toString('hex'),target,
        profile:{id:cached.uuid,name},operation:'player.spawn.set',
        arguments:{player:name,...worldSpawnArgs()}});
      const state=result.snapshot.state;
      return {profile:state.profile,respawn:state.respawn,persistedRespawn:state.persistedRespawn,
        position:state.spawnSourcePosition,inventoryRevision:state.inventoryRevision,gameMode:state.gameMode};
    });
  }
  const playersBeforeWorldSpawn=playerSpawnObservations();
  const overworldSpawn=await worldSpawnExecute(worldSpawnArgs());
  const sameValue=await worldSpawnExecute(worldSpawnArgs());
  assert.equal(sameValue.revision,overworldSpawn.revision);
  const worldSpawnNegativeCalls=dispatches;
  for(const parameters of [worldSpawnArgs('example:missing'),worldSpawnArgs('minecraft:overworld',{x:8.5,y:70,z:8}),
    worldSpawnArgs('minecraft:overworld',{x:8,y:10000,z:8}),
    worldSpawnArgs('minecraft:overworld',{x:10000000,y:70,z:10000000})]){
    const requesting=currentActor();
    await assert.rejects(engine.propose({origin:requesting.origin,slot:0,operation:'world.spawn.set',parameters},requesting));
  }
  rcon('worldborder set 16');
  const worldBorderActor=currentActor();
  await assert.rejects(engine.propose({origin:worldBorderActor.origin,slot:0,operation:'world.spawn.set',
    parameters:worldSpawnArgs('minecraft:overworld',{x:12,y:70,z:12})},worldBorderActor));
  rcon('worldborder set 59999968');assert.equal(dispatches,worldSpawnNegativeCalls);
  // The earlier player fixture loaded this one disposable Nether chunk.
  const netherWorldArgs=worldSpawnArgs('minecraft:the_nether',{x:1,y:70,z:1});
  const netherWorldSpawn=await worldSpawnExecute(netherWorldArgs);
  assert.deepEqual(playerSpawnObservations(),playersBeforeWorldSpawn);
  const staleWorldSpawn=await worldSpawnProposal(worldSpawnArgs());
  rcon('setworldspawn 2 70 2');
  rcon('execute in minecraft:the_nether run setworldspawn 1 70 1');
  rcon('save-all flush');
  const worldSpawnStaleCalls=dispatches;
  assert.equal((await engine.execute(staleWorldSpawn.plan.id,staleWorldSpawn.confirming)).state,'failed');
  assert.equal(dispatches,worldSpawnStaleCalls);
  const finalWorldArgs=worldSpawnArgs('minecraft:overworld',{x:12,y:70,z:12});
  const uncertainWorldSpawn=await worldSpawnProposal(finalWorldArgs);loseNext=true;
  assert.equal((await engine.execute(uncertainWorldSpawn.plan.id,uncertainWorldSpawn.confirming)).state,'unknown');
  const worldSpawnPayload=structuredClone(last),worldSpawnAfterUnknown=worldSpawnInspect(finalWorldArgs);
  assert.ok(sameWorldSpawn(worldSpawnAfterUnknown.savedSpawn,desiredWorldSpawn(finalWorldArgs)));
  assert.equal(JSON.parse(readFileSync(join(root,'state',uncertainWorldSpawn.plan.id+'.json'),'utf8')).state,'verified');
  journal.close();journal=new AdministrativeJournal(join(root,'world-operations.sqlite'));journal.recoverInterrupted();engine=executor();
  const worldSpawnReplayCalls=dispatches;
  assert.equal((await engine.execute(uncertainWorldSpawn.plan.id,uncertainWorldSpawn.confirming)).duplicate,true);
  assert.equal(dispatches,worldSpawnReplayCalls);
  assert.equal(directWorld('apply',{...worldSpawnPayload,nonce:randomBytes(16).toString('hex')}).status,'recorded');
  assert.deepEqual(playerSpawnObservations(),playersBeforeWorldSpawn);
  execFileSync('docker',['restart','--time','120',container],{timeout:150000,stdio:'pipe'});
  let worldSpawnRestored;
  const worldSpawnDeadline=Date.now()+90000;
  while(Date.now()<worldSpawnDeadline){
    try{worldSpawnRestored=worldSpawnInspect(finalWorldArgs);break}catch{}
    await setTimeout(250);
  }
  assert.ok(worldSpawnRestored);
  for(const key of ['configuredSpawn','effectiveSpawn','savedSpawn'])
    assert.ok(sameWorldSpawn(worldSpawnRestored[key],desiredWorldSpawn(finalWorldArgs)));
  assert.deepEqual(playerSpawnObservations(),playersBeforeWorldSpawn);
  assert.equal(directWorld('apply',{...worldSpawnPayload,nonce:randomBytes(16).toString('hex')}).status,'recorded');
  evidence.push({case:'confirmed global world spawn, bounds, ABA and no-replay restart recovery',
    overworld:overworldSpawn.savedSpawn,sameValueRevisionUnchanged:true,loadedNether:netherWorldSpawn.savedSpawn,
    unknownDimensionRefused:true,fractionalCoordinatesRefused:true,buildHeightRefused:true,
    unloadedChunkRefused:true,worldBorderRefused:true,abaRevisionRaceRefused:true,
    nodeState:'unknown',nativeState:'verified',reopenRedispatches:0,nativeDuplicate:'recorded',
    restartedSpawn:worldSpawnRestored.savedSpawn,configuredEffectiveAndSavedExact:true,
    postRestartNativeDuplicate:'recorded',playersObserved:2,playerSpawnAndPositionPreserved:true,
    actualJoinOrDeathRespawnTested:false});
  const borderArgs=(dimension,diameter,transitionSeconds=0)=>({dimension,diameter,transitionSeconds});
  const borderInspect=(dimension='minecraft:overworld')=>directWorld('inspect',{
    version:1,nonce:randomBytes(16).toString('hex'),target,operation:'world.border.set',
    arguments:borderArgs(dimension,128)}); // Inspection never starts a transition.
  async function borderProposal(parameters){
    const requesting=currentActor(),confirming=currentActor();
    const plan=await engine.propose({origin:requesting.origin,slot:0,operation:'world.border.set',parameters},requesting);
    assert.equal(plan.state,'awaiting_confirmation');const calls=dispatches;
    await assert.rejects(engine.execute(plan.id,requesting));assert.equal(dispatches,calls);
    await engine.confirm(plan.id,'yes',confirming);return {plan,confirming};
  }
  async function borderExecute(parameters){
    const prepared=await borderProposal(parameters),outcome=await engine.execute(prepared.plan.id,prepared.confirming);
    assert.equal(outcome.state,'verified');return {prepared,outcome};
  }
  const borderMeta=row=>Object.fromEntries(['centerX','centerZ','damagePerBlock','safeZone','warningBlocks','warningTime']
    .map(key=>[key,row[key]]));
  const originalBorder=borderInspect().snapshot.state,originalNether=borderInspect('minecraft:the_nether').snapshot.state;
  const staticBorder=await borderExecute(borderArgs('minecraft:overworld',128.5));
  assert.equal(staticBorder.outcome.result.evidence.observation.phase,'at_target');
  assert.equal(staticBorder.outcome.result.evidence.observation.persistence,'final_size_saved');
  assert.deepEqual(borderInspect('minecraft:the_nether').snapshot.state.live,originalNether.live);
  await borderExecute(borderArgs('minecraft:the_nether',192));
  assert.equal(borderInspect().snapshot.state.live.size,128.5);
  const shortTransition=await borderExecute(borderArgs('minecraft:overworld',160.5,2));
  const startEvidence=shortTransition.outcome.result.evidence.observation;
  assert.equal(startEvidence.phase,'transition_in_progress');assert.equal(startEvidence.targetReached,false);
  assert.equal(startEvidence.persistence,'transition_plan_saved');
  const busyActor=currentActor(),busyCalls=dispatches;
  await assert.rejects(engine.propose({origin:busyActor.origin,slot:0,operation:'world.border.set',
    parameters:borderArgs('minecraft:overworld',144)},busyActor));
  assert.equal(dispatches,busyCalls);
  const busyRequest={version:1,nonce:randomBytes(16).toString('hex'),target,operation:'world.border.set',
    arguments:borderArgs('minecraft:overworld',144)};
  const busySnapshot=directWorld('inspect',busyRequest).snapshot,busyId=randomBytes(32).toString('hex');
  assert.equal(directWorld('apply',{...busyRequest,expected:busySnapshot,operationId:busyId,
    admissionDeadline:Date.now()+900}).status,'rejected');
  assert.throws(()=>statSync(join(root,'state',busyId+'.json')),/ENOENT/);
  const shortDeadline=Date.now()+10000;let finishedBorder;
  while(Date.now()<shortDeadline){
    finishedBorder=borderInspect().snapshot.state.live;
    if(finishedBorder.remainingTicks===0)break;
    await setTimeout(100);
  }
  assert.equal(finishedBorder.remainingTicks,0);assert.equal(finishedBorder.size,160.5);
  rcon('save-all flush');
  assert.equal(borderInspect().snapshot.state.saved.size,160.5);
  assert.equal(borderInspect().snapshot.state.saved.remainingTicks,0);
  const borderNegativeCalls=dispatches;
  for(const parameters of [borderArgs('example:not_loaded',128),borderArgs('minecraft:overworld',0),
    borderArgs('minecraft:overworld',128,301)]){
    const requesting=currentActor();
    await assert.rejects(engine.propose({origin:requesting.origin,slot:0,operation:'world.border.set',parameters},requesting));
  }
  assert.equal(dispatches,borderNegativeCalls);
  const staleBorder=await borderProposal(borderArgs('minecraft:overworld',144));
  rcon('worldborder set 180');rcon('worldborder set 160.5');rcon('save-all flush');
  const staleBorderCalls=dispatches;
  assert.equal((await engine.execute(staleBorder.plan.id,staleBorder.confirming)).state,'failed');assert.equal(dispatches,staleBorderCalls);
  const borderUnknown=[];
  let finalBorderPayload;
  for(const parameters of [borderArgs('minecraft:overworld',144),borderArgs('minecraft:overworld',192.5,120)]){
    const prepared=await borderProposal(parameters);loseNext=true;
    assert.equal((await engine.execute(prepared.plan.id,prepared.confirming)).state,'unknown');
    finalBorderPayload=structuredClone(last);
    const beforeReplay=borderInspect().snapshot.state.live;
    assert.equal(beforeReplay.target,parameters.diameter);
    assert.equal(JSON.parse(readFileSync(join(root,'state',prepared.plan.id+'.json'),'utf8')).state,'verified');
    journal.close();journal=new AdministrativeJournal(join(root,'world-operations.sqlite'));journal.recoverInterrupted();engine=executor();
    const calls=dispatches;
    assert.equal((await engine.execute(prepared.plan.id,prepared.confirming)).duplicate,true);assert.equal(dispatches,calls);
    assert.equal(directWorld('apply',{...finalBorderPayload,nonce:randomBytes(16).toString('hex')}).status,'recorded');
    const afterReplay=borderInspect().snapshot.state.live;
    assert.equal(afterReplay.target,parameters.diameter);assert.ok(afterReplay.remainingTicks<=beforeReplay.remainingTicks);
    borderUnknown.push({transitionSeconds:parameters.transitionSeconds,nodeState:'unknown',nativeState:'verified',reopenRedispatches:0});
  }
  const beforeBorderRestart=borderInspect().snapshot.state.live;
  execFileSync('docker',['restart','--time','120',container],{timeout:150000,stdio:'pipe'});
  let restoredBorder;
  const borderDeadline=Date.now()+90000;
  while(Date.now()<borderDeadline){
    try{restoredBorder=borderInspect().snapshot.state;break}catch{}
    await setTimeout(250);
  }
  assert.equal(restoredBorder?.live.target,192.5);assert.equal(restoredBorder.saved.target,192.5);
  assert.ok(restoredBorder.live.remainingTicks>0&&restoredBorder.live.remainingTicks<=beforeBorderRestart.remainingTicks);
  assert.ok(restoredBorder.saved.remainingTicks>=restoredBorder.live.remainingTicks&&
    restoredBorder.saved.remainingTicks<=beforeBorderRestart.remainingTicks);
  assert.deepEqual(borderMeta(restoredBorder.live),borderMeta(originalBorder.live));
  assert.deepEqual(borderMeta(restoredBorder.saved),borderMeta(originalBorder.saved));
  assert.equal(borderInspect('minecraft:the_nether').snapshot.state.live.size,192);
  const beforeNativeDuplicate=borderInspect().snapshot.state.live.remainingTicks;
  assert.equal(directWorld('apply',{...finalBorderPayload,nonce:randomBytes(16).toString('hex')}).status,'recorded');
  assert.ok(borderInspect().snapshot.state.live.remainingTicks<=beforeNativeDuplicate);
  evidence.push({case:'confirmed dimension-owned borders, bounded transitions, persistence and no replay',
    staticDiameter:128.5,netherDiameter:192,otherDimensionUnchanged:true,metadataPreserved:true,
    shortTransitionStart:{phase:startEvidence.phase,targetReached:startEvidence.targetReached,persistence:startEvidence.persistence},
    shortTransitionTarget:160.5,shortTransitionCompletedAndSaved:true,
    activeReplacementRefused:true,nativeActiveReplacementRefused:true,boundsAndDimensionRefused:true,abaRaceRefused:true,
    uncertainCases:borderUnknown,restartedTransition:{size:restoredBorder.live.size,target:restoredBorder.live.target,
      remainingTicks:restoredBorder.live.remainingTicks,savedRemainingTicks:restoredBorder.saved.remainingTicks},
    postRestartNativeDuplicate:'recorded',transitionNotReset:true,longTransitionCompletionClaimed:false,
    productionEntrypointTested:false});
  console.log(JSON.stringify({method:'real isolated Minecraft, fixture players and synthetic Discord authority',
    productionMutationsEnabled:false,evidence},null,2));
}finally{writeFileSync(join(root,'world-trace.json'),JSON.stringify(trace,null,2));journal.close()}
