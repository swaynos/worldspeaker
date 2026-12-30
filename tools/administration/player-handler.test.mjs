import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,realpath,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {inflateRawSync} from 'node:zlib';
import {createPlayerMutationHandlers} from '../../companion/src/administration/player-handler.mjs';
import {dockerPlayerMutationTransport} from '../../companion/src/administration/whitelist-handler.mjs';
import {AdministrativeExecutor} from '../../companion/src/administration/execution.mjs';
import {AdministrativeJournal} from '../../companion/src/administration/journal.mjs';
import {planExperience,experienceBits,experienceNeeded} from '../../companion/src/administration/experience-plan.mjs';
import {normalizeEffects,expectedEffects} from '../../companion/src/administration/effect-plan.mjs';
import {desiredRespawn} from '../../companion/src/administration/spawn-plan.mjs';

const target={server:'VoiceSurvival',worldId:'00000000-0000-4000-8000-000000000001'};
const profile={id:'00000000-0000-4000-8000-000000000002',name:'AdminFixture'};
async function fixture(t){
  const root=await realpath(await mkdtemp(join(tmpdir(),'ws-player-handler-')));
  t.after(()=>rm(root,{recursive:true,force:true}));
  await writeFile(join(root,'usercache.json'),JSON.stringify([{uuid:profile.id,name:profile.name,expiresOn:'2099-01-01 00:00:00 +0000'}]));
  const snapshot={target,state:{profile,serverEpoch:'00000000-0000-4000-8000-000000000003',
    playerSession:'00000000-0000-4000-8000-000000000004',gameMode:'survival',persistedGameMode:0,
    inventoryRevision:'a'.repeat(64),item:'minecraft:diamond',matchingCount:0,capacity:2304,persistedMatchingCount:0,
    inventoryScope:'main_36',mainInventoryRevision:'a'.repeat(64),persistedMainInventoryRevision:'a'.repeat(64),
    expectedMainInventoryRevision:'b'.repeat(64),otherInventoryRevision:'c'.repeat(64),
    experience:{level:0,total:0,progressBits:0},persistedExperience:{level:0,total:0,progressBits:0},
    effects:[],savedEffectsRevision:'f'.repeat(64),respawn:{configured:false},persistedRespawn:{configured:false},
    spawnDestination:desiredRespawn({dimension:'minecraft:overworld',position:{x:8,y:70,z:8}}),
    spawnSourcePosition:{dimension:'minecraft:overworld',x:0,y:70,z:0}}};
  const effectObservation={tick:100,live:[],saved:[]};
  let status='observed',calls=0,onApply=()=>{};
  const transport=(action,request)=>{
    calls++;
    if(action==='apply')onApply();
    return {version:1,nonce:request.nonce,status:action==='apply'?'verified':status,
      operationId:request.operationId,snapshot:structuredClone(snapshot),observation:structuredClone(effectObservation)};
  };
  return {root,snapshot,effectObservation,calls:()=>calls,deny:()=>{status='rejected'},onApply(fn){onApply=fn},
    handlers:createPlayerMutationHandlers({target,dataDirectory:root,transport})};
}
test('game-mode capture resolves one current player and does not accept implicit target selectors',async t=>{
  const f=await fixture(t);
  assert.equal(f.handlers['player.gamemode'].capture({player:'AdminFixture',mode:'creative'},{assertCurrent(){}}).state.gameMode,'survival');
  for(const parameters of [{player:'@a',mode:'creative'},{player:'AdminFixture',mode:'operator'},
    {player:'AdminFixture',mode:'creative',command:'op Steve'}])
    assert.throws(()=>f.handlers['player.gamemode'].capture(parameters,{assertCurrent(){}}),/Invalid/);
  assert.equal(f.calls(),1);
});
test('spawn parameters require exact block coordinates and native destination observations',async t=>{
  const f=await fixture(t),handler=f.handlers['player.spawn.set'];
  const parameters={player:'AdminFixture',dimension:'minecraft:overworld',position:{x:8,y:70,z:8}};
  assert.equal(handler.capture(parameters,{assertCurrent(){}}).state.spawnDestination.forced,true);
  for(const change of [{position:{x:8.5,y:70,z:8}},{position:{x:30000000,y:70,z:8}},
    {forced:false},{dimension:'minecraft:overworld;stop'}])
    assert.throws(()=>handler.capture({...parameters,...change},{assertCurrent(){}}));
  f.snapshot.state.persistedRespawn=desiredRespawn(parameters);
  assert.throws(()=>handler.capture(parameters,{assertCurrent(){}}),/baseline/);
  f.deny();assert.throws(()=>handler.capture(parameters,{assertCurrent(){}}),/unavailable/);
});
test('spawn verification requires saved dimension, block, forced/orientation metadata and no teleport',async t=>{
  const f=await fixture(t),handler=f.handlers['player.spawn.set'];
  const parameters={player:'AdminFixture',dimension:'minecraft:overworld',position:{x:8,y:70,z:8}},
    expected=structuredClone(f.snapshot),desired=desiredRespawn(parameters);
  const verify=()=>handler.verify(parameters,{expected,receipt:{status:'verified'},assertCurrent(){}});
  f.snapshot.state.respawn=desired;assert.equal(verify().verified,false);
  f.snapshot.state.persistedRespawn=structuredClone(desired);assert.equal(verify().verified,true);
  f.snapshot.state.persistedRespawn.forced=false;assert.equal(verify().verified,false);
  f.snapshot.state.persistedRespawn=structuredClone(desired);f.snapshot.state.persistedRespawn.yaw=90;
  assert.equal(verify().verified,false);
  f.snapshot.state.persistedRespawn=structuredClone(desired);f.snapshot.state.spawnSourcePosition.x=8;
  assert.equal(verify().verified,false);
});
test('spawn setting requires confirmation and an uncertain persisted result never replays after reopen',async t=>{
  const f=await fixture(t),path=join(f.root,'spawn-operations.sqlite');
  let journal=new AdministrativeJournal(path),effects=0;
  const engine=()=>new AdministrativeExecutor({journal,target,handlers:f.handlers,mutationsEnabled:true});
  const origin={platform:'discord',guild:'1000000000000000001',channel:'2000000000000000001',
    sender:'323456789012345678',message:'423456789012345678'};
  const authority={origin,assertCurrent(){},async authorize(){}},confirming={...authority,origin:{...origin,message:'423456789012345679'}};
  let executor=engine();
  try{
    const parameters={player:'AdminFixture',dimension:'minecraft:overworld',position:{x:8,y:70,z:8}};
    const record=await executor.propose({origin,slot:0,operation:'player.spawn.set',parameters},authority);
    assert.equal(record.state,'awaiting_confirmation');await assert.rejects(executor.execute(record.id,authority));
    await executor.confirm(record.id,'yes',confirming);
    f.onApply(()=>{effects++;f.snapshot.state.respawn=desiredRespawn(parameters);
      f.snapshot.state.persistedRespawn=desiredRespawn(parameters);throw Error('Lost acknowledgement')});
    assert.equal((await executor.execute(record.id,confirming)).state,'unknown');
    journal.close();journal=new AdministrativeJournal(path);journal.recoverInterrupted();executor=engine();
    assert.equal((await executor.execute(record.id,confirming)).duplicate,true);assert.equal(effects,1);
  }finally{journal.close()}
});
test('effect verification permits natural ticking but rejects missing saved results and refreshed expiry',async t=>{
  const f=await fixture(t),parameters={player:'AdminFixture',effect:'minecraft:speed',durationSeconds:60,amplifier:1,hideParticles:false};
  const expected=structuredClone(f.snapshot),row={effect:parameters.effect,amplifier:1,durationTicks:1200,
    ambient:false,visible:true,showIcon:true};
  const receipt={status:'verified',effectObservation:{tick:100,live:[row],saved:[structuredClone(row)]}};
  const verify=()=>f.handlers['player.effect.apply'].verify(parameters,{expected,receipt,assertCurrent(){}});
  f.effectObservation.tick=105;f.effectObservation.live=[{...row,durationTicks:1195}];f.effectObservation.saved=[];
  f.snapshot.state.effects=normalizeEffects(f.effectObservation.live,105);
  assert.throws(verify,/Saved effects disagree/);
  f.effectObservation.saved=[{...row}];assert.equal(verify().verified,true);
  f.effectObservation.live[0].durationTicks=1196;
  f.snapshot.state.effects=normalizeEffects(f.effectObservation.live,105);assert.equal(verify().verified,false);
});
test('effect requests reject overlong duration, amplification, implicit merging and unsupported native observations',async t=>{
  const f=await fixture(t),parameters={player:'AdminFixture',effect:'minecraft:speed',durationSeconds:60,amplifier:1,hideParticles:false};
  for(const override of [{durationSeconds:1201},{amplifier:5},{durationSeconds:0},{effect:'minecraft:speed;op @a'}])
    assert.throws(()=>f.handlers['player.effect.apply'].capture({...parameters,...override},{assertCurrent(){}}));
  const row={effect:'minecraft:speed',amplifier:0,durationTicks:1200,ambient:false,visible:true,showIcon:true};
  f.effectObservation.live=[row];f.effectObservation.saved=[{...row}];
  f.snapshot.state.effects=normalizeEffects([row],100);
  assert.throws(()=>f.handlers['player.effect.apply'].capture(parameters,{assertCurrent(){}}),/merging/);
  f.deny();assert.throws(()=>f.handlers['player.effect.clear'].capture({player:'AdminFixture'},{assertCurrent(){}}),/unavailable/);
  const full=Array.from({length:32},(_,i)=>({effect:'example:effect_'+String(i).padStart(2,'0'),amplifier:0,
    expiryTick:1000,ambient:false,visible:true,showIcon:true}));
  assert.throws(()=>expectedEffects(full,'player.effect.apply',parameters,100),/capacity/);
});
test('effect clear is confirmed and a lost acknowledgment preserves unknown without replay',async t=>{
  const f=await fixture(t),path=join(f.root,'effect-operations.sqlite');
  const row={effect:'minecraft:speed',amplifier:0,durationTicks:1200,ambient:false,visible:true,showIcon:true};
  f.effectObservation.live=[row];f.effectObservation.saved=[{...row}];f.snapshot.state.effects=normalizeEffects([row],100);
  let journal=new AdministrativeJournal(path),effects=0;
  const engine=()=>new AdministrativeExecutor({journal,target,handlers:f.handlers,mutationsEnabled:true});
  const origin={platform:'discord',guild:'1000000000000000001',channel:'2000000000000000001',
    sender:'323456789012345678',message:'423456789012345678'};
  const authority={origin,assertCurrent(){},async authorize(){}},confirming={...authority,origin:{...origin,message:'423456789012345679'}};
  let executor=engine();
  try{
    const record=await executor.propose({origin,slot:0,operation:'player.effect.clear',parameters:{player:'AdminFixture'}},authority);
    assert.equal(record.state,'awaiting_confirmation');await assert.rejects(executor.execute(record.id,authority));
    await executor.confirm(record.id,'yes',confirming);
    f.onApply(()=>{effects++;f.effectObservation.live=[];f.effectObservation.saved=[];f.snapshot.state.effects=[];
      throw Error('Lost acknowledgement')});
    assert.equal((await executor.execute(record.id,confirming)).state,'unknown');
    journal.close();journal=new AdministrativeJournal(path);journal.recoverInterrupted();executor=engine();
    assert.equal((await executor.execute(record.id,confirming)).duplicate,true);assert.equal(effects,1);
  }finally{journal.close()}
});
test('experience plans use vanilla per-level points, float32 transitions and bounded work without overflow',()=>{
  assert.deepEqual([0,14,15,29,30].map(experienceNeeded),[7,35,37,107,112]);
  const start={level:0,total:0,progressBits:0};
  assert.deepEqual(planExperience(start,'player.experience.add',{amount:7,unit:'points'}),
    {level:1,total:7,progressBits:0});
  assert.deepEqual(planExperience({level:30,total:1000,progressBits:0},'player.experience.set',{amount:3,unit:'points'}),
    {level:30,total:1000,progressBits:experienceBits(Math.fround(3/112))});
  for(const [before,operation,args] of [
    [start,'player.experience.set',{amount:7,unit:'points'}],
    [start,'player.experience.add',{amount:1001,unit:'levels'}],
    [{...start,total:2147483647},'player.experience.add',{amount:1,unit:'points'}],
    [{...start,level:10000},'player.experience.add',{amount:1,unit:'levels'}],
    [start,'player.experience.set',{amount:-1,unit:'levels'}]
  ])assert.throws(()=>planExperience(before,operation,args));
});
test('experience capture rejects unsaved state and verification requires all saved XP fields plus preserved inventory',async t=>{
  const f=await fixture(t),handler=f.handlers['player.experience.add'],parameters={player:'AdminFixture',amount:7,unit:'points'};
  const expected=structuredClone(f.snapshot);
  f.snapshot.state.persistedExperience.total=1;
  assert.throws(()=>handler.capture(parameters,{assertCurrent(){}}),/baseline/);
  const verify=()=>handler.verify(parameters,{expected,receipt:{status:'verified'},assertCurrent(){}});
  f.snapshot.state.experience={level:1,total:7,progressBits:0};
  assert.equal(verify().verified,false);
  f.snapshot.state.persistedExperience=structuredClone(f.snapshot.state.experience);assert.equal(verify().verified,true);
  f.snapshot.state.inventoryRevision='d'.repeat(64);assert.equal(verify().verified,false);
  f.snapshot.state.inventoryRevision=expected.state.inventoryRevision;
  f.snapshot.state.persistedExperience.progressBits=experienceBits(0.5);assert.equal(verify().verified,false);
});
test('experience replacement requires confirmation and loss of its acknowledgment cannot replay on reopen',async t=>{
  const f=await fixture(t),path=join(f.root,'xp-operations.sqlite');
  f.snapshot.state.experience={level:30,total:1000,progressBits:experienceBits(0.5)};
  f.snapshot.state.persistedExperience=structuredClone(f.snapshot.state.experience);
  let journal=new AdministrativeJournal(path),effects=0;
  const engine=()=>new AdministrativeExecutor({journal,target,handlers:f.handlers,mutationsEnabled:true});
  const origin={platform:'discord',guild:'1000000000000000001',channel:'2000000000000000001',
    sender:'323456789012345678',message:'423456789012345678'};
  const authority={origin,assertCurrent(){},async authorize(){}},confirming={...authority,origin:{...origin,message:'423456789012345679'}};
  let executor=engine();
  try{
    const operation='player.experience.set',parameters={player:'AdminFixture',amount:0,unit:'levels'};
    const record=await executor.propose({origin,slot:0,operation,parameters},authority);
    assert.equal(record.state,'awaiting_confirmation');await assert.rejects(executor.execute(record.id,authority));
    await executor.confirm(record.id,'yes',confirming);
    f.onApply(()=>{effects++;f.snapshot.state.experience=planExperience(f.snapshot.state.experience,operation,parameters);
      f.snapshot.state.persistedExperience=structuredClone(f.snapshot.state.experience);throw Error('Lost acknowledgment')});
    assert.equal((await executor.execute(record.id,confirming)).state,'unknown');
    journal.close();journal=new AdministrativeJournal(path);journal.recoverInterrupted();executor=engine();
    assert.equal((await executor.execute(record.id,confirming)).duplicate,true);assert.equal(effects,1);
  }finally{journal.close()}
});
test('unavailable and unknown players cannot become a mutation proposal',async t=>{
  const f=await fixture(t);f.deny();
  assert.throws(()=>f.handlers['inventory.give'].capture({player:'AdminFixture',item:'minecraft:diamond',count:16},{assertCurrent(){}}),/unavailable/);
  const calls=f.calls();
  assert.throws(()=>f.handlers['player.gamemode'].capture({player:'Unknown',mode:'creative'},{assertCurrent(){}}),/unavailable/);
  assert.equal(f.calls(),calls);
});
test('insufficient capacity is refused before committing any item grant',async t=>{
  const f=await fixture(t);f.snapshot.state.capacity=15;
  assert.throws(()=>f.handlers['inventory.give'].capture({player:'AdminFixture',item:'minecraft:diamond',count:16},{assertCurrent(){}}),/capacity/);
});
test('game-mode verification requires saved NBT and preserved inventory, not just live mode',async t=>{
  const f=await fixture(t),parameters={player:'AdminFixture',mode:'creative'},expected=structuredClone(f.snapshot);
  f.snapshot.state.gameMode='creative';
  const verify=()=>f.handlers['player.gamemode'].verify(parameters,{expected,receipt:{status:'verified'},assertCurrent(){}});
  assert.equal(verify().verified,false);
  f.snapshot.state.persistedGameMode=1;assert.equal(verify().verified,true);
  f.snapshot.state.inventoryRevision='b'.repeat(64);assert.equal(verify().verified,false);
});
test('item-grant verification requires exact live and persisted deltas and the same player session',async t=>{
  const f=await fixture(t),parameters={player:'AdminFixture',item:'minecraft:diamond',count:16},expected=structuredClone(f.snapshot);
  const verify=()=>f.handlers['inventory.give'].verify(parameters,{expected,receipt:{status:'verified'},assertCurrent(){}});
  f.snapshot.state.matchingCount=16;assert.equal(verify().verified,false);
  f.snapshot.state.persistedMatchingCount=16;assert.equal(verify().verified,true);
  f.snapshot.state.matchingCount=32;assert.equal(verify().verified,false);
  f.snapshot.state.matchingCount=16;
  f.snapshot.state.playerSession='00000000-0000-4000-8000-000000000005';assert.equal(verify().verified,false);
});
test('large player requests are compressed within the bounded console packet',()=>{
  const request={version:1,nonce:'a'.repeat(32),target,profile,operation:'player.gamemode',
    arguments:{player:'AdminFixture',mode:'creative'},operationId:'b'.repeat(64),
    expected:{target,state:{profile,serverEpoch:'c'.repeat(36),playerSession:'d'.repeat(36),
      inventoryRevision:'e'.repeat(64),gameMode:'survival',persistedGameMode:0}}};
  const transport=dockerPlayerMutationTransport('WorldspeakerPlayerFixture-abcdefabcdef',(program,args)=>{
    assert.equal(program,'docker');
    const [capability,action,token]=args[3].split(' ');
    assert.equal(capability,'wsplayer');assert.equal(action,'apply');
    assert.ok(token.startsWith('z_'));assert.ok(Buffer.byteLength(args[3])<=1000);
    assert.deepEqual(JSON.parse(inflateRawSync(Buffer.from(token.slice(2),'base64url'),{maxOutputLength:4096})),request);
    return 'WSADMIN1:'+Buffer.from(JSON.stringify({version:1,nonce:request.nonce,status:'verified'})).toString('base64url');
  });
  assert.equal(transport('apply',request).status,'verified');
});
test('inventory removal refuses partial availability and an unsaved destructive baseline',async t=>{
  const f=await fixture(t),parameters={player:'AdminFixture',item:'minecraft:diamond',count:16};
  f.snapshot.state.matchingCount=15;
  assert.throws(()=>f.handlers['inventory.remove'].capture(parameters,{assertCurrent(){}}),/Insufficient/);
  f.snapshot.state.matchingCount=16;
  f.snapshot.state.persistedMainInventoryRevision='d'.repeat(64);
  assert.throws(()=>f.handlers['inventory.remove'].capture(parameters,{assertCurrent(){}}),/baseline/);
});
test('destructive inventory verification requires the exact planned slots, independent saved contents and preserved scope',async t=>{
  for(const operation of ['inventory.remove','inventory.clear']){
    const f=await fixture(t),parameters={player:'AdminFixture',...(operation==='inventory.remove'?{item:'minecraft:diamond',count:16}:{})};
    f.snapshot.state.matchingCount=32;
    const expected=structuredClone(f.snapshot),verify=()=>f.handlers[operation].verify(parameters,
      {expected,receipt:{status:'verified'},assertCurrent(){}});
    f.snapshot.state.mainInventoryRevision='b'.repeat(64);
    assert.equal(verify().verified,false);
    f.snapshot.state.persistedMainInventoryRevision='b'.repeat(64);assert.equal(verify().verified,true);
    f.snapshot.state.mainInventoryRevision='e'.repeat(64);assert.equal(verify().verified,false);
    f.snapshot.state.mainInventoryRevision='b'.repeat(64);
    f.snapshot.state.otherInventoryRevision='e'.repeat(64);assert.equal(verify().verified,false);
    f.snapshot.state.otherInventoryRevision='c'.repeat(64);
    f.snapshot.state.playerSession='00000000-0000-4000-8000-000000000005';assert.equal(verify().verified,false);
  }
});
test('typed destructive handlers require confirmation and lost acknowledgments remain unknown without replay after reopen',async t=>{
  for(const operation of ['inventory.remove','inventory.clear']){
    const f=await fixture(t),path=join(f.root,'operations.sqlite');
    f.snapshot.state.matchingCount=32;
    let journal=new AdministrativeJournal(path);
    const engine=()=>new AdministrativeExecutor({journal,target,handlers:f.handlers,mutationsEnabled:true});
    const origin={platform:'discord',guild:'1000000000000000001',channel:'2000000000000000001',
      sender:'323456789012345678',message:'423456789012345678'};
    const authority={origin,assertCurrent(){},async authorize(){}};
    const confirming={...authority,origin:{...origin,message:'423456789012345679'}};
    let executor=engine(),effects=0;
    try{
      const record=await executor.propose({origin,slot:0,operation,parameters:{player:'AdminFixture',
        ...(operation==='inventory.remove'?{item:'minecraft:diamond',count:16}:{})}},authority);
      assert.equal(record.state,'awaiting_confirmation');
      await assert.rejects(executor.execute(record.id,authority));
      await executor.confirm(record.id,'yes',confirming);
      f.onApply(()=>{effects++;f.snapshot.state.mainInventoryRevision='b'.repeat(64);
        f.snapshot.state.persistedMainInventoryRevision='b'.repeat(64);throw Error('Lost ack after effect')});
      assert.equal((await executor.execute(record.id,confirming)).state,'unknown');assert.equal(effects,1);
      journal.close();journal=new AdministrativeJournal(path);journal.recoverInterrupted();executor=engine();
      assert.equal((await executor.execute(record.id,confirming)).duplicate,true);assert.equal(effects,1);
    }finally{journal.close()}
  }
});
