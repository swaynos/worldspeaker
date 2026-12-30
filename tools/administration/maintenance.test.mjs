import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,realpath,mkdir,writeFile,readFile,readdir,rm,symlink,link} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {WorldSnapshots} from '../../companion/src/administration/world-snapshots.mjs';
import {createMaintenanceHandlers} from '../../companion/src/administration/maintenance-handlers.mjs';
import {createManagedLifecycle} from '../../companion/src/administration/managed-lifecycle.mjs';
import {AdministrativeJournal} from '../../companion/src/administration/journal.mjs';
import {AdministrativeExecutor} from '../../companion/src/administration/execution.mjs';

const target={server:'VoiceSurvival',worldId:'00000000-0000-4000-8000-000000000001'};
const runtimeIdentity='a'.repeat(64);
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
async function fixture(t){
  const root=await realpath(await mkdtemp(join(tmpdir(),'ws-maintenance-'))),source=join(root,'data'),state=join(root,'state');
  await mkdir(source,{mode:0o700});await mkdir(state,{mode:0o700});await mkdir(join(source,'world'),{mode:0o700});
  await writeFile(join(source,'world/level.dat'),'saved world bytes');
  await writeFile(join(source,'world/session.lock'),'runtime lock must not restore');
  await writeFile(join(source,'ops.json'),'[]');await writeFile(join(source,'server.properties'),'SECRET_MUST_NOT_COPY');
  let running=false,epoch='initial',actions=0,ackLoss=false,permitted=true,message=423456789012419000n;
  const configurationRevision='b'.repeat(64);
  const lifecycle={inspect:()=>({target,running,ready:running,epoch,configurationRevision}),act(action,{assertCurrent}){
    assertCurrent();actions++;
    if(action==='stop')running=false;else{running=true;epoch='epoch-'+actions}
    if(ackLoss)throw Error('Simulated lost lifecycle acknowledgement');
  }};
  const options={sourceDirectory:source,stateDirectory:state,target,runtimeIdentity,
    assertOffline(){if(running)throw Error('Server is running')}};
  const snapshots=new WorldSnapshots(options);
  const journal=new AdministrativeJournal(join(root,'operations.sqlite'));
  const handlers=createMaintenanceHandlers({target,snapshots,lifecycle,verifyTimeoutMillis:500});
  const executor=new AdministrativeExecutor({journal,target,handlers,mutationsEnabled:true});
  const actor=origin=>({origin,assertCurrent(){},async authorize(){if(!permitted)throw Error('Posting revoked')}});
  const origin=()=>({platform:'discord',guild:'1000000000000000001',channel:'2000000000000000001',
    sender:'323456789012345678',message:String(++message)});
  t.after(async()=>{journal.close();await rm(root,{recursive:true,force:true})});
  return {root,source,state,snapshots,journal,executor,options,actions:()=>actions,setRunning(value){running=value},
    loseAck(){ackLoss=true},revoke(){permitted=false},
    async propose(operation,parameters={}){
      const authority=actor(origin());
      const record=await executor.propose({origin:authority.origin,slot:0,operation,parameters},authority);
      return {record,authority};
    },
    async confirm(proposal){
      const authority=actor(origin()),record=await executor.confirm(proposal.record.id,'yes',authority);
      return {record,authority};
    },
    async run(operation,parameters={}){
      let proposal=await this.propose(operation,parameters);
      if(proposal.record.state==='awaiting_confirmation')proposal=await this.confirm(proposal);
      return executor.execute(proposal.record.id,proposal.authority);
    }};
}

test('offline backup and typed isolated restore verify copied bytes without credentials, locks or authority',async t=>{
  const f=await fixture(t),proposal=await f.propose('backup.create');
  await assert.rejects(f.executor.execute(proposal.record.id,proposal.authority),/Trusted Discord event/);
  const approved=await f.confirm(proposal),created=await f.executor.execute(approved.record.id,approved.authority);
  assert.equal(created.state,'verified');
  const backup=created.result.evidence.observation.backup;
  const manifest=JSON.parse(await readFile(join(f.state,'backups',backup,'manifest.json'),'utf8'));
  assert.deepEqual(manifest.files.map(file=>file.path),['ops.json','world/level.dat']);
  const verified=await f.run('backup.verify',{backup});assert.equal(verified.state,'verified');
  const before=await readFile(join(f.source,'world/level.dat'));
  const restored=await f.run('backup.restore_isolated',{backup});
  assert.equal(restored.state,'verified');assert.equal(restored.result.evidence.observation.executionAuthority,false);
  const restoration=restored.result.evidence.observation.restoration;
  assert.equal(await readFile(join(f.state,'restores',restoration,'data/world/level.dat'),'utf8'),before.toString());
  assert.deepEqual(await readFile(join(f.source,'world/level.dat')),before);
  const second=await f.executor.execute(approved.record.id,approved.authority);
  assert.equal(second.duplicate,true);assert.equal((await readdir(join(f.state,'backups'))).length,1);
});
test('a running server cannot become an offline backup proposal',async t=>{
  const f=await fixture(t);f.setRunning(true);
  await assert.rejects(f.propose('backup.create'),/preconditions unavailable/);
  f.setRunning(false);
  const approved=await f.confirm(await f.propose('backup.create'));f.setRunning(true);
  assert.equal((await f.executor.execute(approved.record.id,approved.authority)).state,'failed');
  assert.deepEqual(await readdir(join(f.state,'backups')),[]);
});
test('even a correctly hashed manifest cannot select traversal, runtime locks or unmanaged paths',async t=>{
  const f=await fixture(t),created=await f.run('backup.create'),backup=created.result.evidence.observation.backup;
  const original=JSON.parse(await readFile(join(f.state,'backups',backup,'manifest.json'),'utf8'));
  for(const path of ['../escape','world/../../escape','world\\..\\escape','world/session.lock','server.properties']){
    const manifest=structuredClone(original);manifest.files[0].path=path;
    const value=Buffer.from(JSON.stringify(manifest)),identity=sha(value),directory=join(f.state,'backups',identity);
    await mkdir(directory,{mode:0o700});await writeFile(join(directory,'manifest.json'),value,{mode:0o600});
    assert.throws(()=>f.snapshots.verify(identity),/Unsupported snapshot path/);
  }
  assert.deepEqual(await readdir(join(f.state,'restores')),[]);
});
test('offline source revisions and writer locks cannot be bypassed after confirmation',async t=>{
  const f=await fixture(t),approved=await f.confirm(await f.propose('backup.create'));
  await writeFile(join(f.source,'world/level.dat'),'changed');
  assert.equal((await f.executor.execute(approved.record.id,approved.authority)).state,'failed');
  const next=await f.confirm(await f.propose('backup.create'));
  await writeFile(join(f.state,'maintenance.lock'),'unreconciled writer',{mode:0o600});
  assert.equal((await f.executor.execute(next.record.id,next.authority)).state,'failed');
  assert.deepEqual(await readdir(join(f.state,'backups')),[]);
  assert.equal(await readFile(join(f.state,'maintenance.lock'),'utf8'),'unreconciled writer');
});
test('snapshot sources reject symlinks and hard links rather than following data outside their scope',async t=>{
  for(const mode of ['symlink','hardlink']){
    const f=await fixture(t),secret=join(f.root,'outside');
    await writeFile(secret,'must not read');
    if(mode==='symlink')await symlink(secret,join(f.source,'world/escape'));
    else await link(secret,join(f.source,'world/escape'));
    await assert.rejects(f.propose('backup.create'),/preconditions unavailable/);
    assert.deepEqual(await readdir(join(f.state,'backups')),[]);
  }
});
test('corrupt or unmanaged backup payloads cannot be verified or restored',async t=>{
  const f=await fixture(t),result=await f.run('backup.create'),backup=result.result.evidence.observation.backup;
  const payload=join(f.state,'backups',backup,'data');
  await writeFile(join(payload,'server.properties'),'must not restore',{mode:0o600});
  assert.throws(()=>f.snapshots.verify(backup),/Unmanaged/);
  await rm(join(payload,'server.properties'));
  await writeFile(join(payload,'world/level.dat'),'corrupt',{mode:0o600});
  assert.throws(()=>f.snapshots.verify(backup),/verification failed/);
  await assert.rejects(f.propose('backup.restore_isolated',{backup}),/preconditions unavailable/);
  assert.deepEqual(await readdir(join(f.state,'restores')),[]);
});
test('backup target/runtime mismatches and model paths are refused',async t=>{
  const f=await fixture(t),created=await f.run('backup.create'),backup=created.result.evidence.observation.backup;
  const changed=new WorldSnapshots({...f.options,runtimeIdentity:'c'.repeat(64)});
  assert.throws(()=>changed.verify(backup),/compatibility mismatch/);
  assert.throws(()=>f.snapshots.assertTarget({...target,worldId:'00000000-0000-4000-8000-000000000002'}),/mismatch/);
  for(const operation of ['backup.create','lifecycle.start','backup.restore_isolated']){
    await assert.rejects(f.propose(operation,{backup:'../../outside',path:'/etc',command:'stop'}),/Invalid administrative parameters/);
  }
});
test('snapshot file, total-byte and entry-count limits are enforced before publishing an artifact',async t=>{
  const f=await fixture(t);
  for(const limits of [{maxBytes:4},{maxFileBytes:4},{maxFiles:1}]){
    const limited=new WorldSnapshots({...f.options,...limits});
    assert.throws(()=>limited.source());
  }
  assert.deepEqual(await readdir(join(f.state,'backups')),[]);
});
test('typed lifecycle verifies readiness/epochs and duplicate native events do not repeat actions',async t=>{
  const f=await fixture(t);
  assert.equal((await f.run('lifecycle.start')).state,'verified');assert.equal(f.actions(),1);
  const approved=await f.confirm(await f.propose('lifecycle.restart'));
  assert.equal((await f.executor.execute(approved.record.id,approved.authority)).state,'verified');
  assert.equal(f.actions(),2);
  assert.equal((await f.executor.execute(approved.record.id,approved.authority)).duplicate,true);
  assert.equal(f.actions(),2);
  assert.equal((await f.run('lifecycle.stop')).state,'verified');assert.equal(f.actions(),3);
});
test('uncertain lifecycle effects stay unknown and permission revocation prevents another submission',async t=>{
  const f=await fixture(t);f.setRunning(true);f.loseAck();
  const approved=await f.confirm(await f.propose('lifecycle.stop'));
  assert.equal((await f.executor.execute(approved.record.id,approved.authority)).state,'unknown');
  assert.equal(f.actions(),1);
  assert.equal((await f.executor.execute(approved.record.id,approved.authority)).state,'unknown');assert.equal(f.actions(),1);
  const start=await f.confirm(await f.propose('lifecycle.start'));f.revoke();
  await assert.rejects(f.executor.execute(start.record.id,start.authority),/authority unavailable/);assert.equal(f.actions(),1);
});
test('managed lifecycle pins one executable and fixed Minecraft service arguments with default-off admission',async t=>{
  const f=await fixture(t),path=join(f.root,'manage'),script='#!/bin/sh\nexit 0\n';
  await writeFile(path,script,{mode:0o700});const calls=[];
  const options={manageFile:path,expectedSha256:sha(script),readRuntime:()=>({}),enabled:false};
  const execute=(...args)=>{calls.push(args)};
  const disabled=createManagedLifecycle(options,execute);
  assert.throws(()=>disabled.act('start',{deadline:Date.now()+1000,assertCurrent(){}}),/unavailable/);
  const enabled=createManagedLifecycle({...options,enabled:true},execute);
  enabled.act('stop',{deadline:Date.now()+1000,assertCurrent(){}});
  assert.deepEqual(calls[0].slice(0,2),[path,['stop','--timeout','120','minecraft']]);
  enabled.act('restart',{deadline:Date.now()+1000,assertCurrent(){}});
  assert.deepEqual(calls[1].slice(0,2),[path,['restart','--no-deps','--timeout','120','minecraft']]);
  assert.throws(()=>enabled.act('docker.exec',{deadline:Date.now()+1000,assertCurrent(){}}),/unavailable/);
  assert.throws(()=>enabled.act('start',{deadline:Date.now()-1,assertCurrent(){}}),/deadline/);
  await writeFile(path,'#!/bin/sh\nunexpected\n');
  assert.throws(()=>enabled.inspect(),/Unqualified/);assert.equal(calls.length,2);
});
