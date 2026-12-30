import test from 'node:test';
import assert from 'node:assert/strict';
import {createGameruleHandlers} from '../../companion/src/administration/gamerule-handler.mjs';
import {validateOperation} from '../../companion/src/administration/operation-catalogue.mjs';
const target={server:'VoiceSurvival',worldId:'00000000-0000-4000-8000-000000000001'};
const parameters={rule:'minecraft:keep_inventory',value:true};
function fixture(){
  const state={serverEpoch:'00000000-0000-4000-8000-000000000002',scope:'server',
    rule:parameters.rule,type:'boolean',revision:2,value:false,persisted:true,savedValue:false};
  const calls=[];
  const handler=createGameruleHandlers({target,transport:(action,request)=>{
    calls.push({action,request});
    if(action==='apply'){state.revision++;state.value=request.arguments.value;state.savedValue=state.value;}
    return {status:action==='inspect'?'observed':'verified',operationId:request.operationId,
      snapshot:{target,state:structuredClone(state)}};
  }})['world.gamerule.set'];
  return {handler,state,calls};
}
test('gamerule changes require confirmation as persistent potentially destructive world policy',()=>{
  assert.equal(validateOperation('world.gamerule.set',parameters).requiresConfirmation,true);
});
test('gamerule verification requires native live value, saved value and explicit revision',async()=>{
  const f=fixture(),expected=f.handler.capture(parameters,{assertCurrent(){}});
  const receipt=await f.handler.apply(parameters,{expected,operationId:'a'.repeat(64),
    commit:atomic=>atomic((_snapshot,effect)=>effect())});
  const verify=()=>f.handler.verify(parameters,{expected,receipt,assertCurrent(){}}).verified;
  assert.equal(verify(),true);
  f.state.savedValue=false;assert.equal(verify(),false);
  f.state.savedValue=true;f.state.revision++;assert.equal(verify(),false);
});
test('registered type mismatch, wrong scope and malformed observation fail closed',()=>{
  const f=fixture();
  f.state.type='integer';
  assert.throws(()=>f.handler.capture(parameters,{assertCurrent(){}}),/unavailable/);
  f.state.type='boolean';f.state.scope='client';
  assert.throws(()=>f.handler.capture(parameters,{assertCurrent(){}}),/unavailable/);
  f.state.scope='server';f.state.rule='minecraft:pvp';
  assert.throws(()=>f.handler.capture(parameters,{assertCurrent(){}}),/unavailable/);
});
test('invalid and injected arguments never reach gamerule transport',()=>{
  const f=fixture();
  for(const p of [{rule:'keep_inventory;stop',value:true},{...parameters,dimension:'minecraft:overworld'},
    {...parameters,value:'true'},{...parameters,requiresConfirmation:false}]){
    assert.throws(()=>f.handler.capture(p,{assertCurrent(){}}),/Invalid/);
  }
  assert.equal(f.calls.length,0);
});
test('authority expiry and changed server epoch prevent gamerule verification',async()=>{
  const f=fixture(),expected=f.handler.capture(parameters,{assertCurrent(){}});
  assert.throws(()=>f.handler.verify(parameters,{expected,receipt:{status:'verified'},
    assertCurrent(){throw Error('Turn ended')}}),/Turn ended/);
  f.state.value=true;f.state.savedValue=true;f.state.revision++;
  f.state.serverEpoch='00000000-0000-4000-8000-000000000003';
  assert.equal(f.handler.verify(parameters,{expected,receipt:{status:'verified'},assertCurrent(){}}).verified,false);
});
