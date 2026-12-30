import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,realpath,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createModerationHandlers} from '../../companion/src/administration/moderation-handler.mjs';
const target={server:'VoiceSurvival',worldId:'00000000-0000-4000-8000-000000000001'};
const profile={id:'00000000-0000-4000-8000-000000000002',name:'AdminFixture'};
async function fixture(t){
  const root=await realpath(await mkdtemp(join(tmpdir(),'ws-moderation-')));
  t.after(()=>rm(root,{recursive:true,force:true}));
  await writeFile(join(root,'usercache.json'),JSON.stringify([{uuid:profile.id,name:profile.name,expiresOn:'2099-01-01 00:00:00 +0000'}]));
  const state={profile,serverEpoch:'00000000-0000-4000-8000-000000000003',
    session:'00000000-0000-4000-8000-000000000004',connected:true,banned:false,persistedBan:false,
    banReason:'',savedBanReason:'',banExpires:'',savedBanExpires:'',banRevision:'a'.repeat(64),
    operator:false,persistedOperator:false,operatorLevel:-1,savedOperatorLevel:-1,
    operatorBypass:false,savedOperatorBypass:false,defaultOperatorLevel:4,opRevision:'b'.repeat(64)};
  let calls=0;
  const handlers=createModerationHandlers({target,dataDirectory:root,transport:()=>{
    calls++;return {status:'observed',snapshot:{target,state:structuredClone(state)}};
  }});
  return {handlers,state,calls:()=>calls};
}
test('operator grant verification requires persisted privileges, not only live membership',async t=>{
  const f=await fixture(t),p={player:'AdminFixture'},h=f.handlers['player.operator.grant'];
  const expected=h.capture(p,{assertCurrent(){}});
  Object.assign(f.state,{operator:true,persistedOperator:true,operatorLevel:4,savedOperatorLevel:4});
  const verify=async()=>(await h.verify(p,{expected,receipt:{status:'verified'},assertCurrent(){}})).verified;
  assert.equal(await verify(),true);
  f.state.savedOperatorLevel=2;assert.equal(await verify(),false);
  f.state.savedOperatorLevel=4;f.state.banRevision='c'.repeat(64);assert.equal(await verify(),false);
});
test('ban verification requires exact persisted reason, permanent expiry and disconnect observation',async t=>{
  const f=await fixture(t),p={player:'AdminFixture',reason:'Griefing'},h=f.handlers['player.ban'];
  const expected=h.capture(p,{assertCurrent(){}});
  Object.assign(f.state,{connected:false,banned:true,persistedBan:true,banReason:'Griefing',
    savedBanReason:'Griefing',savedBanExpires:'forever'});
  const verify=async()=>(await h.verify(p,{expected,receipt:{status:'submitted'},assertCurrent(){}})).verified;
  assert.equal(await verify(),true);
  f.state.savedBanReason='Other reason';assert.equal(await verify(),false);
});
test('kick verification can observe asynchronous completion but never retries its effect',async t=>{
  const f=await fixture(t),p={player:'AdminFixture'},h=f.handlers['player.kick'];
  const expected=h.capture(p,{assertCurrent(){}}),before=f.calls();
  let assertions=0;
  const result=await h.verify(p,{expected,receipt:{status:'submitted'},assertCurrent(){
    if(++assertions===2)f.state.connected=false;
  }});
  assert.equal(result.verified,true);
  assert.equal(f.calls()-before,2,'two independent reads, no effect dispatch');
});
test('offline kick, selectors and injected authority are refused',async t=>{
  const f=await fixture(t),h=f.handlers['player.kick'];
  f.state.connected=false;
  assert.throws(()=>h.capture({player:'AdminFixture'},{assertCurrent(){}}),/connected player unavailable/);
  for(const p of [{player:'@a'},{player:'AdminFixture',command:'stop'},{player:'AdminFixture',requiresConfirmation:false}]){
    assert.throws(()=>h.capture(p,{assertCurrent(){}}),/Invalid/);
  }
});
test('an expired invocation cannot retain a moderation verification loop',async t=>{
  const f=await fixture(t),p={player:'AdminFixture'},h=f.handlers['player.kick'];
  const expected=h.capture(p,{assertCurrent(){}});let calls=0;
  await assert.rejects(h.verify(p,{expected,receipt:{status:'submitted'},assertCurrent(){
    if(++calls>1)throw Error('Turn ended');
  }}),/Turn ended/);
});

test('a submitted disconnect is not success while the original session remains connected',async t=>{
  const f=await fixture(t),p={player:'AdminFixture'},h=f.handlers['player.kick'];
  const expected=h.capture(p,{assertCurrent(){}});
  let clock=0;
  t.mock.method(Date,'now',()=>clock+=3000);
  const result=await h.verify(p,{expected,receipt:{status:'submitted'},assertCurrent(){}});
  assert.equal(result.verified,false);
});

test('a replacement session is never disconnected by verification of the original kick',async t=>{
  const f=await fixture(t),p={player:'AdminFixture'},h=f.handlers['player.kick'];
  const expected=h.capture(p,{assertCurrent(){}});
  f.state.session='00000000-0000-4000-8000-000000000005';
  const before=f.calls();
  const result=await h.verify(p,{expected,receipt:{status:'submitted'},assertCurrent(){}});
  assert.equal(result.verified,true);
  assert.equal(f.calls(),before+1,'observation only, no replacement-session effect');
  assert.equal(f.state.connected,true);
});
