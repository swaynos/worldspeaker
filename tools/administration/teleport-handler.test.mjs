import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,realpath,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createTeleportHandlers} from '../../companion/src/administration/teleport-handler.mjs';
const target={server:'VoiceSurvival',worldId:'00000000-0000-4000-8000-000000000001'};
const profile={id:'00000000-0000-4000-8000-000000000002',name:'AdminFixture'};
async function fixture(t){
  const root=await realpath(await mkdtemp(join(tmpdir(),'ws-teleport-handler-')));
  t.after(()=>rm(root,{recursive:true,force:true}));
  await writeFile(join(root,'usercache.json'),JSON.stringify([{uuid:profile.id,name:profile.name,expiresOn:'2099-01-01 00:00:00 +0000'}]));
  const point={dimension:'minecraft:overworld',x:8,y:70,z:8};
  const snapshot={target,state:{profile,serverEpoch:'00000000-0000-4000-8000-000000000003',
    playerSession:'00000000-0000-4000-8000-000000000004',gameMode:'creative',inventoryRevision:'a'.repeat(64),
    sourceDimension:'minecraft:overworld',destination:{...point,playerId:'00000000-0000-4000-8000-000000000005',
      playerSession:'00000000-0000-4000-8000-000000000006'}}};
  const observation={live:{...point},saved:{...point}};
  let calls=0;
  const handlers=createTeleportHandlers({target,dataDirectory:root,transport:()=>{
    calls++;return {status:'observed',snapshot:structuredClone(snapshot),observation:structuredClone(observation)};
  }});
  return {handlers,snapshot,observation,calls:()=>calls};
}
test('teleport verification requires actual and saved positions, not an acknowledgement',async t=>{
  const f=await fixture(t),parameters={player:'AdminFixture',dimension:'minecraft:overworld',position:{x:8,y:70,z:8}};
  const handler=f.handlers['player.teleport'],expected=handler.capture(parameters,{assertCurrent(){}});
  const verify=()=>handler.verify(parameters,{expected,receipt:{status:'verified'},assertCurrent(){}});
  assert.equal(verify().verified,true);
  f.observation.saved.x=0;assert.equal(verify().verified,false);
  f.observation.saved.x=8;f.observation.live.dimension='minecraft:the_nether';
  assert.equal(verify().verified,false);
});
test('inventory changes and replacement player sessions invalidate teleport verification',async t=>{
  const f=await fixture(t),parameters={player:'AdminFixture',destination:'OtherFixture'};
  const handler=f.handlers['player.teleport_to_player'],expected=handler.capture(parameters,{assertCurrent(){}});
  f.snapshot.state.inventoryRevision='b'.repeat(64);
  assert.equal(handler.verify(parameters,{expected,receipt:{status:'verified'},assertCurrent(){}}).verified,false);
  f.snapshot.state.inventoryRevision='a'.repeat(64);
  f.snapshot.state.playerSession='00000000-0000-4000-8000-000000000007';
  assert.equal(handler.verify(parameters,{expected,receipt:{status:'verified'},assertCurrent(){}}).verified,false);
});
test('selectors, unknown fields, nonfinite coordinates and fabricated destination identities are refused',async t=>{
  const f=await fixture(t),handler=f.handlers['player.teleport'];
  for(const parameters of [{player:'@a',dimension:'minecraft:overworld',position:{x:8,y:70,z:8}},
    {player:'AdminFixture',dimension:'minecraft:overworld',position:{x:Infinity,y:70,z:8}},
    {player:'AdminFixture',dimension:'minecraft:overworld',position:{x:8,y:70,z:8},command:'tp @a 0 0 0'}]){
    assert.throws(()=>handler.capture(parameters,{assertCurrent(){}}));
  }
  assert.equal(f.calls(),0);
  delete f.snapshot.state.destination.playerSession;
  assert.throws(()=>f.handlers['player.teleport_to_player'].capture({player:'AdminFixture',destination:'OtherFixture'},
    {assertCurrent(){}}),/unavailable/);
});
