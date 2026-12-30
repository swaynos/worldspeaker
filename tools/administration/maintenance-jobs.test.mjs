import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,realpath,writeFile,readFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {AdministrativeJournal} from '../../companion/src/administration/journal.mjs';
import {AdministrativeExecutor} from '../../companion/src/administration/execution.mjs';
import {ConversationReceipts} from '../../companion/src/administration/conversation-receipts.mjs';
import {MaintenanceJobs} from '../../companion/src/administration/maintenance-jobs.mjs';
import {MaintenanceService,maintenanceWorkerIdentity} from '../../companion/src/administration/maintenance-service.mjs';
import {receiptExecutionRecord} from '../../companion/src/administration/execution-receipt.mjs';

const binding={agent:'zeus',account:'default',guild:'1000000000000000001',channel:'2000000000000000001'};
const target={server:'VoiceSurvival',worldId:'00000000-0000-4000-8000-000000000001'};
const deferred=()=>{let resolve;return {promise:new Promise(r=>{resolve=r}),resolve:(value)=>resolve(value)}};
async function fixture(t,options={}){
  const root=await realpath(await mkdtemp(join(tmpdir(),'ws-maintenance-jobs-'))),script=join(root,'worker.mjs'),configPath=join(root,'worker.json');
  execFileSync(fileURLToPath(new URL('../node_modules/.bin/esbuild',import.meta.url)),[
    fileURLToPath(new URL('./maintenance-job-worker-fixture.mjs',import.meta.url)),'--bundle','--platform=node','--format=esm','--outfile='+script],
    {stdio:'pipe'});
  const config={binding,target,journalPath:join(root,'operations.sqlite'),receiptsPath:join(root,'receipts.sqlite'),
    jobsPath:join(root,'jobs.sqlite'),effectFile:join(root,'effect'),gateFile:join(root,'gate'),...options.worker};
  const {chmod}=await import('node:fs/promises');await chmod(script,0o600);
  await writeFile(configPath,JSON.stringify(config),{mode:0o600});
  const revision=maintenanceWorkerIdentity(script,configPath);
  const journal=new AdministrativeJournal(config.journalPath),receipts=new ConversationReceipts({path:config.receiptsPath,binding});
  let now=Date.now(),permitted=true,event=423456789012439000n,authCalls=0,active=true;
  const jobOptions={path:config.jobsPath,binding,target,capabilityRevision:revision,journal,receipts,enabled:options.enabled??true,now:()=>now};
  let jobs=new MaintenanceJobs(jobOptions);
  const handler={capture(){return {target,state:{value:0,maintenance:{mode:'service_owned_job',maxQueueMillis:300000}}}},
    apply(){throw Error('Must execute only in worker')},verify(){throw Error('Must verify only in worker')}};
  const executor=new AdministrativeExecutor({journal,target,handlers:{'lifecycle.stop':handler,'world.save':handler}});
  const actor=()=>({origin:{platform:'discord',guild:binding.guild,channel:binding.channel,sender:'323456789012345678',message:String(++event)},
    assertCurrent(){if(!active)throw Error('Native invocation ended')},async authorize(){this.assertCurrent()}});
  const stages=new Map();
  const service=()=>new MaintenanceService({jobs,workerScript:script,workerConfig:configPath,capabilityRevision:revision,
    maxWorkerMillis:5000,
    async authorizeRequester(request){
      authCalls++;
      return {allowed:permitted,digest:request.digest,nonce:request.nonce};
    },
    onEvent:event=>{stages.get(event.stage)?.resolve(event)}});
  let owner=service();
  t.after(async()=>{
    assert.equal(owner.activeCount,0);
    jobs.close();receipts.close();journal.close();await rm(root,{recursive:true,force:true});
  });
  return {root,config,actor,journal,receipts,jobOptions,get jobs(){return jobs},get owner(){return owner},authCalls:()=>authCalls,
    revoke(){permitted=false},end(){active=false},resume(){active=true},
    tick(delta){now+=delta},stage(name){const d=deferred();stages.set(name,d);return d.promise},
    async prepare(){
      const original=actor(),record=await executor.propose({origin:original.origin,slot:0,operation:options.operation??'lifecycle.stop',parameters:{}},original);
      if(record.state==='requested'){
        receipts.reserve(original.origin,{action:'propose',namespace:'operation',operation:record.operation,parameters:{}});
        const result={status:'recorded',namespace:'operation',action:'propose',record,executionEnabled:false};
        receipts.finish(original.origin,result);return {record,authority:original,result};
      }
      const confirming=actor(),ready=await executor.confirm(record.id,'yes',confirming);
      receipts.reserve(confirming.origin,{action:'confirm',namespace:'operation',id:record.id});
      const result={status:'recorded',namespace:'operation',action:'confirm',record:ready,executionEnabled:false};
      receipts.finish(confirming.origin,result);
      return {record:ready,authority:confirming,result};
    },
    reopen(){
      jobs.close();jobs=new MaintenanceJobs(jobOptions);owner=service();
    }
  };
}
test('durable submission outlives the native invocation and fresh permissions are checked by the service worker',{timeout:20000},async t=>{
  const f=await fixture(t),prepared=await f.prepare(),job=await f.owner.submit(prepared.authority);
  assert.equal(job.state,'queued');f.end();
  const result=await f.owner.runNext();
  assert.equal(result.state,'verified');assert.ok(f.authCalls()>=3);
  assert.equal(await readFile(f.config.effectFile,'utf8'),'one effect');
  f.resume();assert.equal((await f.owner.submit(prepared.authority)).duplicate,true);
  assert.equal(await f.owner.runNext(),undefined);
});
test('non-destructive world save delegates the exact original ready proposal to a service worker',{timeout:20000},async t=>{
  const f=await fixture(t,{operation:'world.save'}),prepared=await f.prepare();
  assert.equal(prepared.record.state,'requested');
  assert.throws(()=>receiptExecutionRecord(prepared.result),/service-owned maintenance route/);
  const job=await f.owner.submit(prepared.authority);assert.equal(job.state,'queued');f.end();
  assert.equal((await f.owner.runNext()).state,'verified');
  assert.equal(await readFile(f.config.effectFile,'utf8'),'one effect');
  assert.equal(await f.owner.runNext(),undefined);
});
test('parent status stays responsive while a child performs blocking admitted work',{timeout:20000},async t=>{
  const f=await fixture(t,{worker:{blockMillis:1500}}),prepared=await f.prepare();
  const job=await f.owner.submit(prepared.authority),began=f.stage('effect_begin'),work=f.owner.runNext();
  await began;
  const status=await f.owner.status(job.id,f.actor());assert.equal(status.state,'admitted');
  assert.equal((await work).state,'verified');
});
test('revocation after a queue wait is checked again before final effect admission',{timeout:20000},async t=>{
  const f=await fixture(t,{worker:{gateBefore:true}}),prepared=await f.prepare();
  await f.owner.submit(prepared.authority);const stage=f.stage('queued_before_commit'),work=f.owner.runNext();
  await stage;f.revoke();await writeFile(f.config.gateFile,'release',{mode:0o600});
  assert.equal((await work).state,'failed');await assert.rejects(readFile(f.config.effectFile),/ENOENT/);
});
test('cancellation while queued or waiting prevents the effect',{timeout:20000},async t=>{
  const f=await fixture(t,{worker:{gateBefore:true}}),prepared=await f.prepare();
  const job=await f.owner.submit(prepared.authority),stage=f.stage('queued_before_commit'),work=f.owner.runNext();
  await stage;assert.equal((await f.owner.cancel(job.id,f.actor())).state,'cancelled');
  assert.equal((await work).state,'cancelled');await assert.rejects(readFile(f.config.effectFile),/ENOENT/);
});
test('killed admitted worker stays unknown across reopen, blocks the lane and never replays',{timeout:20000},async t=>{
  const f=await fixture(t,{worker:{gateAfter:true}}),prepared=await f.prepare();
  const job=await f.owner.submit(prepared.authority),stage=f.stage('effect_written'),work=f.owner.runNext();
  const event=await stage;process.kill(event.pid,'SIGKILL');
  assert.equal((await work).state,'unknown');assert.equal(await readFile(f.config.effectFile,'utf8'),'one effect');
  f.journal.recoverInterrupted();f.reopen();
  assert.equal((await f.owner.submit(prepared.authority)).state,'unknown');
  assert.equal(await f.owner.runNext(),undefined);
  const status=await f.owner.status(job.id,f.actor());assert.equal(status.state,'unknown');
});
test('recovery requires native quiescence and queued expiry survives clock rollback',{timeout:20000},async t=>{
  const f=await fixture(t),prepared=await f.prepare(),job=await f.owner.submit(prepared.authority);
  assert.throws(()=>f.jobs.recoverInterrupted(()=>false),/quiescence required/);
  const claim=f.jobs.claim();assert.equal(claim.id,job.id);
  assert.deepEqual(f.jobs.recoverInterrupted(()=>true),[job.id]);
  assert.equal(f.jobs.finish(job.id,claim.owner,{state:'verified',result:{}}).state,'unknown');
  assert.equal((await f.owner.status(job.id,f.actor())).state,'unknown');
  assert.throws(()=>f.jobs.reconcile(job.id,{observed:'no effect'},()=>false),/quiescence required/);
  f.jobs.reconcile(job.id,{observed:'worker never started; no effect'},()=>true);
  const second=await f.prepare();await f.owner.submit(second.authority);
  f.tick(300001);assert.equal(await f.owner.runNext(),undefined);
  f.reopen();f.tick(-300001);assert.equal(await f.owner.runNext(),undefined);
  assert.equal((await f.owner.status(second.record.id,f.actor())).state,'failed');
});
test('default-off and receipt policy prohibit native bypasses and immediate execution',{timeout:20000},async t=>{
  const f=await fixture(t,{enabled:false}),prepared=await f.prepare();
  await assert.rejects(f.owner.submit(prepared.authority),/disabled/);
  assert.throws(()=>receiptExecutionRecord(prepared.result),/service-owned maintenance route/);
  assert.equal(receiptExecutionRecord(prepared.result,{maintenance:true}).id,prepared.record.id);
  assert.equal(await f.owner.runNext(),undefined);
});
test('a second service instance cannot claim an already owned job',{timeout:20000},async t=>{
  const f=await fixture(t),prepared=await f.prepare();await f.owner.submit(prepared.authority);
  assert.ok(f.jobs.claim());
  const other=new MaintenanceJobs(f.jobOptions);
  try{assert.equal(other.claim(),undefined)}finally{other.close()}
  assert.deepEqual(f.jobs.recoverInterrupted(()=>true),[prepared.record.id]);
  await assert.rejects(readFile(f.config.effectFile),/ENOENT/);
});
test('cancellation after an admitted effect reports unknown, never rollback or replay',{timeout:20000},async t=>{
  const f=await fixture(t,{worker:{gateAfter:true}}),prepared=await f.prepare();
  const job=await f.owner.submit(prepared.authority),stage=f.stage('effect_written'),work=f.owner.runNext();
  await stage;
  assert.equal((await f.owner.cancel(job.id,f.actor())).state,'cancel_requested');
  assert.equal((await work).state,'unknown');
  assert.equal(await readFile(f.config.effectFile,'utf8'),'one effect');
  assert.equal(await f.owner.runNext(),undefined);
});
test('old immediate-operation confirmation cannot silently become a queued delegation',{timeout:20000},async t=>{
  const f=await fixture(t),request=f.actor();
  const record=f.journal.prepare(request.origin,0,'lifecycle.stop',{arguments:{},precondition:{target,state:{value:0}}});
  f.journal.requestConfirmation(record.id,300000);
  const confirming=f.actor(),ready=f.journal.confirm(record.id,confirming.origin,'yes');
  f.receipts.reserve(confirming.origin,{action:'confirm',namespace:'operation',id:record.id});
  f.receipts.finish(confirming.origin,{status:'recorded',namespace:'operation',action:'confirm',
    executionEnabled:false,record:ready});
  await assert.rejects(f.owner.submit(confirming),/service-owned maintenance route/);
  assert.equal(await f.owner.runNext(),undefined);
});
