import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,realpathSync,rmSync,readFileSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {validateOperation} from '../../companion/src/administration/operation-catalogue.mjs';

async function fixture(t,options={}){
  const root=realpathSync(mkdtempSync(join(tmpdir(),'startup-policy-qualification-')));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const bundled=join(root,'fixture.mjs');
  execFileSync('tools/node_modules/.bin/esbuild',['tools/administration/startup-policy-fixture.mjs','--bundle','--platform=node','--format=esm','--outfile='+bundled],{stdio:'pipe'});
  const {startupFixture,playerA,playerB}=await import(pathToFileURL(bundled));
  const f=await startupFixture(root,options);t.after(()=>f.close());return {...f,source:f,playerA,playerB};
}
const conversation='worldspeaker.conversation.set',access='worldspeaker.access.denial.set',rollback='worldspeaker.policy.rollback';
test('startup policy array validation refuses holes, accessors, extra fields, duplicates, wildcards and coercion',()=>{
  for(const players of [['*'],['Steve'],['00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000001'],new Array(1)])
    assert.throws(()=>validateOperation(conversation,{mode:'listed',players}));
  const players=['00000000-0000-4000-8000-000000000001'];players.extra=true;
  assert.throws(()=>validateOperation(conversation,{mode:'listed',players}));
  assert.throws(()=>validateOperation(access,{ability:'shell.exec',denied:true}));
  assert.throws(()=>validateOperation(access,{ability:'worldspeaker.core.observe_player',denied:'true'}));
});
test('native startup loader accepts confirmed conversation file activation; unrelated settings and snapshots remain immutable',async t=>{
  const f=await fixture(t),before=await f.load(),credential=readFileSync(join(f.root,'policy/credential.txt')),
    model=readFileSync(join(f.root,'model.json')),personality=readFileSync(join(f.root,'personality.txt'));
  const p=await f.propose(conversation,{mode:'listed',players:[f.playerB]});
  assert.equal(p.record.state,'awaiting_confirmation');
  await assert.rejects(f.engine.execute(p.record.id,p.authority));
  const a=f.actor();await f.engine.confirm(p.record.id,'yes',a);
  const changed=await f.engine.execute(p.record.id,a);
  assert.equal(changed.state,'verified');
  assert.equal(changed.result.evidence.observation.minecraftAdoption,'restart_required');
  const after=await f.load();assert.deepEqual(after.server.conversationAllowedPlayers,[f.playerB]);
  assert.deepEqual(before.server.conversationAllowedPlayers,[f.playerA]);
  assert.deepEqual(after.abilityPolicy,before.abilityPolicy);
  assert.equal(after.server.characterDisplayName,before.server.characterDisplayName);
  assert.deepEqual(readFileSync(join(f.root,'policy/credential.txt')),credential);
  assert.deepEqual(readFileSync(join(f.root,'model.json')),model);
  assert.deepEqual(readFileSync(join(f.root,'personality.txt')),personality);
  const bytes=readFileSync(f.bundleFile);
  assert.equal((await f.engine.execute(p.record.id,a)).duplicate,true);assert.deepEqual(readFileSync(f.bundleFile),bytes);
});
test('owned access denial and policy rollback preserve grants, other denials/protection and monotonic revision',async t=>{
  const f=await fixture(t),before=await f.load();
  const result=await f.change(access,{ability:'worldspeaker.core.observe_player',denied:true});
  assert.equal(result.state,'verified');
  const current=await f.load();assert.equal(current.abilityPolicy.revision,4);
  assert.equal(current.abilityPolicy.denials.length,2);
  assert.deepEqual(current.abilityPolicy.grants,before.abilityPolicy.grants);
  const backup=result.result.evidence.observation.backup;
  assert.equal((await f.change(rollback,{backup})).state,'verified');
  const restored=await f.load();assert.equal(restored.abilityPolicy.revision,5);
  assert.deepEqual(restored.abilityPolicy.denials,before.abilityPolicy.denials);
  assert.equal(restored.abilityPolicy.externalClaimsMode,'REQUIRED');
});
test('explicit all-authenticated mode is separate from listed mode; incompatible lists and invalid policy cannot be published',async t=>{
  const f=await fixture(t);
  await assert.rejects(f.propose(conversation,{mode:'all_authenticated',players:[f.playerA]}),/preconditions/);
  assert.equal((await f.change(conversation,{mode:'all_authenticated',players:[]})).state,'verified');
  assert.equal((await f.load()).server.allAuthenticatedPlayers,true);
  assert.equal((await f.change(conversation,{mode:'listed',players:[]})).state,'verified');
  assert.equal((await f.load()).server.allAuthenticatedPlayers,undefined);
});
test('default-off, stale inputs, post-preparation revocation and changed unmanaged rollback settings refuse effects',async t=>{
  const off=await fixture(t,{enabled:false});
  assert.equal((await off.change(conversation,{mode:'listed',players:[]})).state,'failed');
  const options={},f=await fixture(t,options);
  const first=await f.change(conversation,{mode:'listed',players:[]});
  const backup=first.result.evidence.observation.backup,raw=JSON.parse(readFileSync(f.bundleFile));
  raw.server.characterDisplayName='Archivist';writeFileSync(f.bundleFile,JSON.stringify(raw),{mode:0o600});
  await assert.rejects(f.propose(rollback,{backup}),/preconditions/);
  const p=await f.propose(conversation,{mode:'listed',players:[f.playerA]}),a=f.actor();
  await f.engine.confirm(p.record.id,'yes',a);
  writeFileSync(join(f.root,'model.json'),readFileSync(join(f.root,'model.json')));
  assert.equal((await f.engine.execute(p.record.id,a)).state,'failed');
  options.afterPrepare=()=>f.revoke();
  assert.equal((await f.change(conversation,{mode:'listed',players:[f.playerB]})).state,'failed');
});
test('lost startup owner acknowledgment preserves source unknown and blocks all policy lanes after reopen',async t=>{
  const f=await fixture(t,{loseAck:true}),result=await f.change(conversation,{mode:'listed',players:[f.playerB]});
  assert.equal(result.state,'unknown');assert.deepEqual((await f.load()).server.conversationAllowedPlayers,[f.playerB]);
  assert.equal(f.owner.lookup(result.id).state,'verified');
  await f.source.reopen();
  const next=await f.source.change(access,{ability:'worldspeaker.core.observe_player',denied:true});
  assert.equal(next.state,'failed');
  assert.equal(f.source.journal.get(result.id).state,'unknown');
});
test('startup policy no-op avoids rewrite; clearing an owned denial cannot remove a foreign denial',async t=>{
  const f=await fixture(t),bytes=readFileSync(f.bundleFile);
  assert.equal((await f.change(conversation,{mode:'listed',players:[f.playerA]})).state,'verified');
  assert.deepEqual(readFileSync(f.bundleFile),bytes);
  assert.equal((await f.change(access,{ability:'worldspeaker.core.strike_lightning',denied:false})).state,'verified');
  assert.deepEqual(readFileSync(f.bundleFile),bytes);
  assert.equal((await f.load()).abilityPolicy.denials.length,1);
});
test('rollback refuses tampered backup and expired admission never initiates a startup publication',async t=>{
  const f=await fixture(t),first=await f.change(conversation,{mode:'listed',players:[f.playerB]});
  const backup=first.result.evidence.observation.backup,path=join(f.root,'state/backups',backup+'.json');
  writeFileSync(path,readFileSync(path,'utf8')+' ');
  await assert.rejects(f.propose(rollback,{backup}),/preconditions/);
  const before=readFileSync(f.bundleFile),prepared=await f.owner.prepare(conversation,{mode:'listed',players:[f.playerA]});
  try{assert.throws(()=>prepared.commit('a'.repeat(64),Date.now()-1),/admission/)}finally{prepared.close()}
  assert.deepEqual(readFileSync(f.bundleFile),before);
});
test('monotonic expiry after durable startup admission leaves unknown and blocks other policy operations',async t=>{
  let ticks=0;
  const f=await fixture(t,{monotonicNow:()=>++ticks<3?0:2000}),before=readFileSync(f.bundleFile);
  const result=await f.change(conversation,{mode:'listed',players:[f.playerB]});
  assert.equal(result.state,'unknown');assert.equal(f.owner.lookup(result.id).state,'executing');
  assert.deepEqual(readFileSync(f.bundleFile),before);
  assert.equal((await f.change(access,{ability:'worldspeaker.core.observe_player',denied:true})).state,'failed');
});
test('full supported 32-player policy remains within the original durable precondition limits',async t=>{
  const f=await fixture(t),players=Array.from({length:32},(_,i)=>'00000000-0000-4000-8000-'+(i+1).toString(16).padStart(12,'0'));
  assert.equal((await f.change(conversation,{mode:'listed',players})).state,'verified');
  assert.equal((await f.load()).server.conversationAllowedPlayers.length,32);
});
