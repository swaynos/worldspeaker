import test from 'node:test';
import assert from 'node:assert/strict';
import {createWorldSaveHandlers} from '../../companion/src/administration/world-save-handler.mjs';
import {receiptExecutionRecord} from '../../companion/src/administration/execution-receipt.mjs';
const target={server:'VoiceSurvival',worldId:'00000000-0000-4000-8000-000000000001'};
function fixture(){
  const snapshot={target,state:{serverEpoch:'00000000-0000-4000-8000-000000000002',scope:'server',revision:0,
    dimensions:['minecraft:overworld','minecraft:the_nether'],savingEnabled:true,
    maintenance:{mode:'service_owned_job',maxQueueMillis:300000}}};
  const observation={scope:'server',revision:0,witnessRevision:0,hasSaveWitness:true,nativeFlushReturned:true,
    metadataVerified:true,savedDimensions:[...snapshot.state.dimensions],allChunksIndependentlyVerified:false,
    chunkWitnesses:[{dimension:'minecraft:overworld',x:0,z:0,liveBlockHash:'a'.repeat(64),savedBlockHash:'a'.repeat(64),verified:true}]};
  let effects=0;
  const handler=createWorldSaveHandlers({target,transport(action,request){
    if(action==='apply'){effects++;snapshot.state.revision++;observation.revision++;observation.witnessRevision++}
    return {status:action==='apply'?'verified':'observed',operationId:request.operationId,
      snapshot:structuredClone(snapshot),observation:structuredClone(observation)};
  }})['world.save'];
  return {handler,snapshot,observation,effects:()=>effects};
}
const commit=async atomic=>atomic((_snapshot,effect)=>effect());
test('world save accepts no force/path/dimension arguments and binds service-owned routing',()=>{
  const f=fixture();
  for(const args of [{force:true},{flush:false},{path:'/world'},{dimension:'minecraft:the_nether'},{command:'save-all'}])
    assert.throws(()=>f.handler.capture(args,{assertCurrent(){}}));
  const expected=f.handler.capture({},{assertCurrent(){}});
  assert.deepEqual(expected.state.maintenance,{mode:'service_owned_job',maxQueueMillis:300000});
  const ready={status:'recorded',namespace:'operation',action:'propose',executionEnabled:false,record:{
    id:'b'.repeat(64),origin:{platform:'discord',guild:'1000000000000000001',channel:'2000000000000000001',
      sender:'323456789012345678',message:'423456789012345678'},
    operation:'world.save',state:'requested',confirmationEvent:null,expires:null,parameters:{arguments:{},precondition:expected}}};
  assert.throws(()=>receiptExecutionRecord(ready),/service-owned maintenance route/);
  assert.equal(receiptExecutionRecord(ready,{maintenance:true}),ready.record);
  assert.equal(f.effects(),0);
});
test('world save refuses saving-disabled and changed-scope observations without effects',()=>{
  const f=fixture();f.snapshot.state.savingEnabled=false;
  assert.throws(()=>f.handler.capture({},{assertCurrent(){}}),/disabled/);
  f.snapshot.state.savingEnabled=true;f.snapshot.state.scope='dimension';
  assert.throws(()=>f.handler.capture({},{assertCurrent(){}}),/unavailable/);
  assert.equal(f.effects(),0);
});
test('world save requires independent metadata and matching region block witnesses without claiming every chunk',async()=>{
  const f=fixture(),expected=f.handler.capture({},{assertCurrent(){}});
  const receipt=await f.handler.apply({},{expected,commit,operationId:'c'.repeat(64)});
  const verify=()=>f.handler.verify({},{expected,receipt,assertCurrent(){}});
  assert.equal(verify().verified,true);assert.equal(verify().observation.allChunksIndependentlyVerified,false);
  f.observation.metadataVerified=false;assert.equal(verify().verified,false);f.observation.metadataVerified=true;
  f.observation.chunkWitnesses[0].savedBlockHash='d'.repeat(64);assert.equal(verify().verified,false);
  f.observation.chunkWitnesses[0].savedBlockHash='a'.repeat(64);
  f.observation.allChunksIndependentlyVerified=true;assert.equal(verify().verified,false);
});
test('world save refuses another save revision, lost witness or server restart as fresh verification',async()=>{
  const f=fixture(),expected=f.handler.capture({},{assertCurrent(){}});
  const receipt=await f.handler.apply({},{expected,commit,operationId:'e'.repeat(64)});
  const verify=()=>f.handler.verify({},{expected,receipt,assertCurrent(){}});
  f.snapshot.state.revision++;f.observation.revision++;assert.equal(verify().verified,false);
  f.snapshot.state.revision--;f.observation.revision--;
  f.observation.hasSaveWitness=false;assert.equal(verify().verified,false);f.observation.hasSaveWitness=true;
  f.snapshot.state.serverEpoch='00000000-0000-4000-8000-000000000003';assert.equal(verify().verified,false);
});
