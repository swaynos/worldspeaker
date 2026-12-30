import test from 'node:test';
import assert from 'node:assert/strict';
import {createWorldMutationHandlers} from '../../companion/src/administration/world-handler.mjs';
const target={server:'VoiceSurvival',worldId:'00000000-0000-4000-8000-000000000001'};
const epoch='00000000-0000-4000-8000-000000000002',dimension='minecraft:overworld';
function fixture(operation){
  const time=operation==='world.time.set';
  const snapshot={target,state:{serverEpoch:epoch,dimension,revision:0,...(time?
    {clock:'minecraft:overworld',rate:1,paused:false}:{weather:'clear'})}};
  const observation={gameTime:100,revision:0,...(time?{ticks:200,rate:1,paused:false}:
    {weather:'clear',clearTicks:1200,rainTicks:0,thunderTicks:0})};
  let calls=0;
  const handlers=createWorldMutationHandlers({target,transport:(action,request)=>{
    calls++;
    if(action==='apply'){
      snapshot.state.revision++;observation.revision++;
      if(time)observation.ticks=request.arguments.ticks;
      else{
        snapshot.state.weather=request.arguments.weather;observation.weather=request.arguments.weather;
        observation.clearTicks=0;observation.rainTicks=(request.arguments.durationSeconds??300)*20;
      }
    }
    return {status:action==='apply'?'verified':'observed',operationId:request.operationId,
      snapshot:structuredClone(snapshot),observation:structuredClone(observation)};
  }});
  return {handler:handlers[operation],snapshot,observation,calls:()=>calls};
}
const commit=async atomic=>atomic((_current,effect)=>effect());
test('time verification allows natural tick progression but not later manual clock edits',async()=>{
  const f=fixture('world.time.set'),parameters={dimension,ticks:1000};
  const expected=f.handler.capture(parameters,{assertCurrent(){}});
  const receipt=await f.handler.apply(parameters,{expected,commit,operationId:'a'.repeat(64)});
  f.observation.gameTime+=10;f.observation.ticks+=10;
  const verify=()=>f.handler.verify(parameters,{expected,receipt,assertCurrent(){}});
  assert.equal(verify().verified,true);
  f.snapshot.state.revision++;f.observation.revision++;
  assert.equal(verify().verified,false);
});
test('a different clock cannot be mistaken for the proposed dimension clock',async()=>{
  const f=fixture('world.time.set'),parameters={dimension,ticks:1000};
  const expected=f.handler.capture(parameters,{assertCurrent(){}});
  const receipt=await f.handler.apply(parameters,{expected,commit,operationId:'a'.repeat(64)});
  f.snapshot.state.clock='minecraft:the_end';
  assert.equal(f.handler.verify(parameters,{expected,receipt,assertCurrent(){}}).verified,false);
});
test('paused clocks are verified without assuming ordinary time advancement',async()=>{
  const f=fixture('world.time.set'),parameters={dimension,ticks:6000};
  f.snapshot.state.paused=true;f.observation.paused=true;
  const expected=f.handler.capture(parameters,{assertCurrent(){}});
  const receipt=await f.handler.apply(parameters,{expected,commit,operationId:'a'.repeat(64)});
  f.observation.gameTime+=20;
  assert.equal(f.handler.verify(parameters,{expected,receipt,assertCurrent(){}}).verified,true);
});
test('weather verification checks the requested mode, committed duration and subsequent revision',async()=>{
  const f=fixture('world.weather.set'),parameters={dimension,weather:'rain',durationSeconds:60};
  const expected=f.handler.capture(parameters,{assertCurrent(){}});
  const receipt=await f.handler.apply(parameters,{expected,commit,operationId:'a'.repeat(64)});
  f.observation.gameTime+=10;f.observation.rainTicks-=10;f.observation.thunderTicks=1190;
  const verify=()=>f.handler.verify(parameters,{expected,receipt,assertCurrent(){}});
  assert.equal(verify().verified,true);
  f.observation.rainTicks=0;assert.equal(verify().verified,false);
  f.observation.rainTicks=1190;f.snapshot.state.revision++;f.observation.revision++;
  assert.equal(verify().verified,false);
});
test('invalid world arguments and mutation-policy overrides never reach the transport',()=>{
  const f=fixture('world.weather.set');
  for(const parameters of [{dimension,weather:'rain',durationSeconds:0},
    {dimension:'overworld; stop',weather:'rain'},{dimension,weather:'clear',command:'stop'},
    {dimension,weather:'rain',requiresConfirmation:false}]){
    assert.throws(()=>f.handler.capture(parameters,{assertCurrent(){}}),/Invalid/);
  }
  assert.equal(f.calls(),0);
});
test('a changed server epoch prevents stale world verification after restart',async()=>{
  const f=fixture('world.time.set'),parameters={dimension,ticks:1000};
  const expected=f.handler.capture(parameters,{assertCurrent(){}});
  const receipt=await f.handler.apply(parameters,{expected,commit,operationId:'a'.repeat(64)});
  f.snapshot.state.serverEpoch='00000000-0000-4000-8000-000000000003';
  assert.equal(f.handler.verify(parameters,{expected,receipt,assertCurrent(){}}).verified,false);
});
