import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,realpath,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createBorderHandlers} from '../../companion/src/administration/border-handler.mjs';
import {AdministrativeJournal} from '../../companion/src/administration/journal.mjs';
import {AdministrativeExecutor} from '../../companion/src/administration/execution.mjs';
const target={server:'VoiceSurvival',worldId:'00000000-0000-4000-8000-000000000001'},dimension='minecraft:overworld';
function fixture(){
  const row={centerX:0,centerZ:0,damagePerBlock:0.2,safeZone:5,warningBlocks:5,warningTime:15,size:100,remainingTicks:0,target:100};
  const snapshot={target,state:{serverEpoch:'00000000-0000-4000-8000-000000000002',scope:'dimension',dimension,
    revision:0,absoluteMaxSize:29999984,otherRevisions:{'minecraft:the_nether':0},live:structuredClone(row),saved:structuredClone(row)}};
  let gameTime=100,dispatches=0,lose=false,start;
  const observation=()=>{const {serverEpoch,...state}=snapshot.state;return {...structuredClone(state),gameTime}};
  const handlers=createBorderHandlers({target,transport(action,request){
    if(action==='apply'){
      dispatches++;snapshot.state.revision++;
      const from=snapshot.state.live.size,to=request.arguments.diameter;
      const ticks=from===to?0:request.arguments.transitionSeconds*20;start={from,to,ticks,time:gameTime};
      Object.assign(snapshot.state.live,{size:ticks?from:to,target:to,remainingTicks:ticks});
      snapshot.state.saved=structuredClone(snapshot.state.live);
      if(lose)throw Error('Lost acknowledgment');
    }
    return {status:action==='apply'?'verified':'observed',operationId:request.operationId,
      snapshot:structuredClone(snapshot),observation:observation()};
  }});
  return {snapshot,handlers,handler:handlers['world.border.set'],dispatches:()=>dispatches,lose(){lose=true},
    advance(ticks,save=false){
      gameTime+=ticks;
      const remaining=Math.max(0,start.ticks-(gameTime-start.time));
      Object.assign(snapshot.state.live,{remainingTicks:remaining,size:remaining?start.to+(start.from-start.to)*remaining/start.ticks:start.to});
      if(save)snapshot.state.saved=structuredClone(snapshot.state.live);
    }};
}
const parameters={dimension,diameter:150.5,transitionSeconds:2};
const commit=async atomic=>atomic((_snapshot,effect)=>effect());
test('border inputs refuse excess duration, nonfinite sizes, commands and unrequested metadata',()=>{
  const f=fixture();
  for(const changes of [{transitionSeconds:301},{transitionSeconds:-1},{diameter:Infinity},{diameter:0},
    {dimension:'minecraft:overworld;stop'},{centerX:5},{force:true}])
    assert.throws(()=>f.handler.capture({...parameters,...changes},{assertCurrent(){}}));
  assert.equal(f.dispatches(),0);
});
test('border capture refuses active/unsaved plans and clipped geometry',()=>{
  const f=fixture();f.snapshot.state.live.remainingTicks=1;
  assert.throws(()=>f.handler.capture(parameters,{assertCurrent(){}}),/Active/);
  f.snapshot.state.live.remainingTicks=0;f.snapshot.state.saved.size=101;
  assert.throws(()=>f.handler.capture(parameters,{assertCurrent(){}}),/unsaved/);
  f.snapshot.state.saved.size=100;
  f.snapshot.state.live.centerX=f.snapshot.state.saved.centerX=29999980;
  assert.throws(()=>f.handler.capture(parameters,{assertCurrent(){}}),/clipped/);
});
test('border transition verification distinguishes durable start, ticking, target and saved final state',async()=>{
  const f=fixture(),expected=f.handler.capture(parameters,{assertCurrent(){}});
  const receipt=await f.handler.apply(parameters,{expected,commit,operationId:'a'.repeat(64)});
  const verify=()=>f.handler.verify(parameters,{expected,receipt,assertCurrent(){}});
  assert.equal(verify().verified,true);assert.equal(verify().observation.targetReached,false);
  assert.equal(verify().observation.phase,'transition_in_progress');
  f.advance(10);assert.equal(verify().verified,true);
  f.advance(10,true);assert.equal(verify().verified,true);
  f.advance(20);assert.equal(verify().verified,true);
  assert.equal(verify().observation.phase,'at_target');assert.equal(verify().observation.persistence,'transition_plan_saved');
  f.advance(0,true);assert.equal(verify().observation.persistence,'final_size_saved');
});
test('border verification rejects another edit, dimension change, saved target or false motion',async()=>{
  const f=fixture(),expected=f.handler.capture(parameters,{assertCurrent(){}});
  const receipt=await f.handler.apply(parameters,{expected,commit,operationId:'b'.repeat(64)});
  f.advance(10);
  const verify=()=>f.handler.verify(parameters,{expected,receipt,assertCurrent(){}});
  f.snapshot.state.saved.target=150;assert.equal(verify().verified,false);f.snapshot.state.saved.target=150.5;
  f.snapshot.state.live.size+=20;assert.equal(verify().verified,false);f.snapshot.state.live.size-=20;
  f.snapshot.state.otherRevisions['minecraft:the_nether']=1;assert.equal(verify().verified,false);
  f.snapshot.state.otherRevisions['minecraft:the_nether']=0;
  f.snapshot.state.revision+=2;assert.equal(verify().verified,false);
});
test('border resizing requires confirmation, fresh permission and no replay after uncertain admission',async()=>{
  const f=fixture(),root=await realpath(await mkdtemp(join(tmpdir(),'ws-border-'))),path=join(root,'journal.sqlite');
  let journal=new AdministrativeJournal(path),allowed=true;
  const engine=()=>new AdministrativeExecutor({journal,target,handlers:f.handlers,mutationsEnabled:true});
  const origin={platform:'discord',guild:'1000000000000000001',channel:'2000000000000000001',
    sender:'323456789012345678',message:'423456789012345678'};
  const actor={origin,assertCurrent(){},async authorize(){if(!allowed)throw Error('Posting revoked')}};
  const confirming={...actor,origin:{...origin,message:'423456789012345679'}};
  let executor=engine();
  try{
    const record=await executor.propose({origin,slot:0,operation:'world.border.set',parameters},actor);
    assert.equal(record.state,'awaiting_confirmation');await assert.rejects(executor.execute(record.id,actor));
    await executor.confirm(record.id,'yes',confirming);
    allowed=false;await assert.rejects(executor.execute(record.id,confirming));assert.equal(f.dispatches(),0);
    allowed=true;f.lose();assert.equal((await executor.execute(record.id,confirming)).state,'unknown');
    journal.close();journal=new AdministrativeJournal(path);journal.recoverInterrupted();executor=engine();
    assert.equal((await executor.execute(record.id,confirming)).duplicate,true);assert.equal(f.dispatches(),1);
  }finally{journal.close();await rm(root,{recursive:true,force:true})}
});
