import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,realpath,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createDifficultyHandlers} from '../../companion/src/administration/difficulty-handler.mjs';
import {AdministrativeJournal} from '../../companion/src/administration/journal.mjs';
import {AdministrativeExecutor} from '../../companion/src/administration/execution.mjs';
const target={server:'VoiceSurvival',worldId:'00000000-0000-4000-8000-000000000001'};
function fixture(){
  const snapshot={target,state:{serverEpoch:'00000000-0000-4000-8000-000000000002',scope:'server',revision:0,
    difficulty:'normal',savedDifficulty:'normal',configuredDifficulty:'normal',locked:false,hardcore:false,
    savedLocked:false,savedHardcore:false,cachedSettingsCurrent:true,startupManaged:false,propertiesRevision:'a'.repeat(64),
    dimensions:{'minecraft:overworld':'normal','minecraft:the_nether':'normal'}}};
  let dispatches=0,lose=false;
  const handlers=createDifficultyHandlers({target,transport(action,request){
    if(action==='apply'){
      dispatches++;snapshot.state.revision++;
      for(const key of ['difficulty','savedDifficulty','configuredDifficulty'])snapshot.state[key]=request.arguments.difficulty;
      for(const key of Object.keys(snapshot.state.dimensions))snapshot.state.dimensions[key]=request.arguments.difficulty;
      if(lose)throw Error('Lost acknowledgment');
    }
    return {status:action==='apply'?'verified':'observed',operationId:request.operationId,snapshot:structuredClone(snapshot)};
  }});
  return {handlers,handler:handlers['world.difficulty.set'],snapshot,dispatches:()=>dispatches,lose(){lose=true}};
}
test('difficulty refuses policy overrides and invalid or dimension-selected commands',()=>{
  const f=fixture();
  for(const parameters of [{difficulty:'normal;stop'},{difficulty:3},{difficulty:'impossible'},
    {difficulty:'hard',force:true},{difficulty:'easy',dimension:'minecraft:the_nether'}])
    assert.throws(()=>f.handler.capture(parameters,{assertCurrent(){}}));
  assert.equal(f.dispatches(),0);
});
test('difficulty capture refuses locked, hardcore, externally managed and stale native settings',()=>{
  for(const [key,value] of [['locked',true],['hardcore',true],['startupManaged',true],['cachedSettingsCurrent',false],
    ['savedDifficulty','easy'],['configuredDifficulty','easy'],['savedLocked',true]]){
    const f=fixture();f.snapshot.state[key]=value;
    assert.throws(()=>f.handler.capture({difficulty:'hard'},{assertCurrent(){}}),/locked|managed|unsynchronized/);
    assert.equal(f.dispatches(),0);
  }
});
test('difficulty verification requires saved world, startup property, all dimensions and exact revision',async()=>{
  const f=fixture(),parameters={difficulty:'hard'},expected=f.handler.capture(parameters,{assertCurrent(){}});
  const receipt=await f.handler.apply(parameters,{expected,operationId:'b'.repeat(64),
    commit:async atomic=>atomic((_current,effect)=>effect())});
  const verify=()=>f.handler.verify(parameters,{expected,receipt,assertCurrent(){}});
  assert.equal(verify().verified,true);
  for(const [key,value] of [['savedDifficulty','normal'],['configuredDifficulty','normal'],['revision',3],
    ['serverEpoch','00000000-0000-4000-8000-000000000003']]){
    const previous=f.snapshot.state[key];f.snapshot.state[key]=value;assert.equal(verify().verified,false);f.snapshot.state[key]=previous;
  }
  f.snapshot.state.dimensions['minecraft:the_nether']='normal';assert.equal(verify().verified,false);
});
test('confirmed difficulty rechecks posting authority and unknown effects never replay after reopen',async t=>{
  const f=fixture(),root=await realpath(await mkdtemp(join(tmpdir(),'ws-difficulty-'))),path=join(root,'journal.sqlite');
  let journal=new AdministrativeJournal(path),allowed=true;
  const engine=()=>new AdministrativeExecutor({journal,target,handlers:f.handlers,mutationsEnabled:true});
  const origin={platform:'discord',guild:'1000000000000000001',channel:'2000000000000000001',
    sender:'323456789012345678',message:'423456789012345678'};
  const actor={origin,assertCurrent(){},async authorize(){if(!allowed)throw Error('Posting revoked')}};
  const confirming={...actor,origin:{...origin,message:'423456789012345679'}};
  let executor=engine();
  try{
    const record=await executor.propose({origin,slot:0,operation:'world.difficulty.set',parameters:{difficulty:'hard'}},actor);
    assert.equal(record.state,'awaiting_confirmation');await assert.rejects(executor.execute(record.id,actor));
    await executor.confirm(record.id,'yes',confirming);
    allowed=false;await assert.rejects(executor.execute(record.id,confirming));assert.equal(f.dispatches(),0);
    allowed=true;f.lose();assert.equal((await executor.execute(record.id,confirming)).state,'unknown');
    journal.close();journal=new AdministrativeJournal(path);journal.recoverInterrupted();executor=engine();
    assert.equal((await executor.execute(record.id,confirming)).duplicate,true);assert.equal(f.dispatches(),1);
  }finally{journal.close();await rm(root,{recursive:true,force:true})}
});
