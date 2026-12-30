import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,realpath,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createWorldSpawnHandlers,desiredWorldSpawn} from '../../companion/src/administration/world-spawn-handler.mjs';
import {AdministrativeJournal} from '../../companion/src/administration/journal.mjs';
import {AdministrativeExecutor} from '../../companion/src/administration/execution.mjs';
const target={server:'VoiceSurvival',worldId:'00000000-0000-4000-8000-000000000001'};
const parameters={dimension:'minecraft:overworld',position:{x:8,y:70,z:8}};
function fixture(){
  const initial=desiredWorldSpawn({dimension:'minecraft:overworld',position:{x:0,y:70,z:0}});
  const snapshot={target,state:{scope:'server',serverEpoch:'00000000-0000-4000-8000-000000000002',revision:0,
    spawnDestination:desiredWorldSpawn(parameters),configuredSpawn:structuredClone(initial),
    effectiveSpawn:structuredClone(initial),savedSpawn:structuredClone(initial)}};
  let dispatches=0,lose=false;
  const handlers=createWorldSpawnHandlers({target,transport(action,request){
    if(action==='apply'){
      dispatches++;
      if(snapshot.state.configuredSpawn.x!==request.arguments.position.x)snapshot.state.revision++;
      for(const key of ['configuredSpawn','effectiveSpawn','savedSpawn'])snapshot.state[key]=desiredWorldSpawn(request.arguments);
      if(lose)throw Error('Lost acknowledgement');
    }
    return {status:action==='apply'?'verified':'observed',operationId:request.operationId,snapshot:structuredClone(snapshot)};
  }});
  return {snapshot,handlers,handler:handlers['world.spawn.set'],dispatches:()=>dispatches,lose(){lose=true}};
}
test('world spawn refuses fractional coordinates, unknown fields, adjusted and unsaved baselines',()=>{
  const f=fixture();
  for(const args of [{...parameters,position:{x:8.5,y:70,z:8}},{...parameters,position:{x:30000000,y:70,z:8}},
    {...parameters,player:'Steve'},{...parameters,dimension:'minecraft:overworld;stop'},{...parameters,force:true}])
    assert.throws(()=>f.handler.capture(args,{assertCurrent(){}}));
  f.snapshot.state.effectiveSpawn.x=1;
  assert.throws(()=>f.handler.capture(parameters,{assertCurrent(){}}),/unsynchronized|adjusted/);
  f.snapshot.state.effectiveSpawn.x=0;f.snapshot.state.savedSpawn.x=1;
  assert.throws(()=>f.handler.capture(parameters,{assertCurrent(){}}),/unsynchronized|adjusted/);
  assert.equal(f.dispatches(),0);
});
test('world spawn verification requires configured, effective, saved metadata and exact revision',async()=>{
  const f=fixture(),expected=f.handler.capture(parameters,{assertCurrent(){}});
  const receipt=await f.handler.apply(parameters,{expected,operationId:'a'.repeat(64),
    commit:async atomic=>atomic((_snapshot,effect)=>effect())});
  const verify=()=>f.handler.verify(parameters,{expected,receipt,assertCurrent(){}});
  assert.equal(verify().verified,true);
  for(const key of ['configuredSpawn','effectiveSpawn','savedSpawn']){
    f.snapshot.state[key].yaw=90;assert.equal(verify().verified,false);f.snapshot.state[key].yaw=0;
  }
  f.snapshot.state.revision+=2;assert.equal(verify().verified,false);f.snapshot.state.revision-=2;
  f.snapshot.state.serverEpoch='00000000-0000-4000-8000-000000000003';assert.equal(verify().verified,false);
});
test('same-value world spawn verifies a native no-op without inventing a revision advance',async()=>{
  const f=fixture();
  for(const key of ['configuredSpawn','effectiveSpawn','savedSpawn'])f.snapshot.state[key]=desiredWorldSpawn(parameters);
  const expected=f.handler.capture(parameters,{assertCurrent(){}});
  const receipt=await f.handler.apply(parameters,{expected,operationId:'b'.repeat(64),
    commit:async atomic=>atomic((_snapshot,effect)=>effect())});
  assert.equal(f.handler.verify(parameters,{expected,receipt,assertCurrent(){}}).verified,true);
  assert.equal(f.snapshot.state.revision,0);
});
test('world spawn requires confirmation, fresh permission and no replay of an unknown persisted effect',async()=>{
  const f=fixture(),root=await realpath(await mkdtemp(join(tmpdir(),'ws-world-spawn-'))),path=join(root,'journal.sqlite');
  let journal=new AdministrativeJournal(path),allowed=true;
  const engine=()=>new AdministrativeExecutor({journal,target,handlers:f.handlers,mutationsEnabled:true});
  const origin={platform:'discord',guild:'1000000000000000001',channel:'2000000000000000001',
    sender:'323456789012345678',message:'423456789012345678'};
  const actor={origin,assertCurrent(){},async authorize(){if(!allowed)throw Error('Posting revoked')}};
  const confirming={...actor,origin:{...origin,message:'423456789012345679'}};
  let executor=engine();
  try{
    const record=await executor.propose({origin,slot:0,operation:'world.spawn.set',parameters},actor);
    assert.equal(record.state,'awaiting_confirmation');await assert.rejects(executor.execute(record.id,actor));
    await executor.confirm(record.id,'yes',confirming);
    allowed=false;await assert.rejects(executor.execute(record.id,confirming));assert.equal(f.dispatches(),0);
    allowed=true;f.lose();assert.equal((await executor.execute(record.id,confirming)).state,'unknown');
    journal.close();journal=new AdministrativeJournal(path);journal.recoverInterrupted();executor=engine();
    assert.equal((await executor.execute(record.id,confirming)).duplicate,true);assert.equal(f.dispatches(),1);
  }finally{journal.close();await rm(root,{recursive:true,force:true})}
});
