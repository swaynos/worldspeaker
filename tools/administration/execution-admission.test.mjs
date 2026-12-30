import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,realpath,writeFile,readFile,chmod,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {X509Certificate} from 'node:crypto';
import {AdministrativeJournal} from '../../companion/src/administration/journal.mjs';
import {AdministrativeExecutor} from '../../companion/src/administration/execution.mjs';
import {createExecutionAdmission,bindExecutionApprover} from '../../companion/src/administration/execution-admission.mjs';
import {invokeExecutionAdmission} from '../../companion/src/administration/client.mjs';
import {administrationServer} from './readonly-service.mjs';

const binding={agent:'zeus',account:'default',guild:'1000000000000000001',channel:'2000000000000000001'};
const origin={platform:'discord',guild:binding.guild,channel:binding.channel,sender:'323456789012345678',message:'423456789012345678'};
const target={server:'VoiceSurvival',worldId:'00000000-0000-4000-8000-000000000001'};
const deferred=()=>{let resolve;return {promise:new Promise(r=>{resolve=r}),resolve:(...args)=>resolve(...args)}};
async function fixture(t,{enabled=true}={}){
  const root=await realpath(await mkdtemp(join(tmpdir(),'ws-execution-')));
  const ssl=(...args)=>execFileSync('openssl',args,{cwd:root,stdio:'pipe'});
  await writeFile(join(root,'conf'),'[req]\ndistinguished_name=dn\n[dn]\n[ca]\nbasicConstraints=critical,CA:TRUE\n[leaf]\nsubjectAltName=IP:127.0.0.1\nbasicConstraints=CA:FALSE\n');
  ssl('req','-new','-x509','-newkey','rsa:2048','-nodes','-days','1','-subj','/CN=ExecutionFixtureCA',
    '-config','conf','-extensions','ca','-out','ca.pem','-keyout','ca.key');
  for(const who of ['server','client']){
    ssl('req','-new','-newkey','rsa:2048','-nodes','-subj',`/CN=${who}`,'-out',who+'.csr','-keyout',who+'.key');
    ssl('x509','-req','-in',who+'.csr','-CA','ca.pem','-CAkey','ca.key','-set_serial',who==='server'?'1':'2',
      '-days','1','-extfile','conf','-extensions','leaf','-out',who+'.pem');
  }
  for(const name of ['ca.pem','client.pem','client.key'])await chmod(join(root,name),0o600);
  const [ca,cert,key,client]=await Promise.all(['ca.pem','server.pem','server.key','client.pem'].map(n=>readFile(join(root,n))));
  let clock=1000,value=0,effects=0,posting=true,active=true,reads=0;
  const deadlines=[];
  let beforeCommit=async()=>{},beforeVerify=async()=>{};
  const settled=deferred();
  const journal=new AdministrativeJournal(join(root,'operations.sqlite'));
  for(const name of ['finish','failBeforeExecution']){
    const original=journal[name].bind(journal);
    t.mock.method(journal,name,(...args)=>{const r=original(...args);settled.resolve(r);return r});
  }
  const handler={
    capture(){return {target,state:{value}}},
    async apply(_parameters,{commit,getEffectDeadline}){
      await beforeCommit();
      return commit(admit=>admit({target,state:{value}},()=>{
        deadlines.push(getEffectDeadline());effects++;value++;return {applied:true};
      }));
    },
    async verify(){await beforeVerify();return {verified:value===1,target,observation:{value}}}
  };
  const executor=new AdministrativeExecutor({journal,target,handlers:{'player.teleport':handler,'player.ban':handler},mutationsEnabled:true});
  const local={origin,assertCurrent(){},async authorize(){}};
  const plan=await executor.propose({origin,slot:0,operation:'player.teleport',
    parameters:{player:'AdminFixture',dimension:'minecraft:overworld',position:{x:8,y:70,z:8}}},local);
  const source=new AbortController();
  const context={agentId:'zeus',agentAccountId:'default',messageChannel:'discord',nativeChannelId:binding.channel,
    requesterSenderId:origin.sender,runId:'fixture-run',sessionId:'fixture-session',
    assertInvocationCurrent(){if(!active)throw Error('Invocation ended')}};
  const nativeEvent={origin,runId:context.runId,sessionId:context.sessionId,signal:source.signal,
    assertCurrent(){if(source.signal.aborted)throw Error('Native event ended')}};
  t.mock.method(globalThis,'fetch',async url=>{
    reads++;
    if(url.endsWith('/channels/'+binding.channel))return Response.json({id:binding.channel,type:0,guild_id:binding.guild,permission_overwrites:[]});
    if(url.endsWith('/guilds/'+binding.guild))return Response.json({id:binding.guild,roles:[{id:binding.guild,permissions:posting?'3072':'1024'}]});
    return Response.json({user:{id:origin.sender},roles:[]});
  });
  const approver=bindExecutionApprover({context,binding,nativeEvent,getDiscord:()=>({token:'fixture-only'}),record:plan});
  const admission=createExecutionAdmission({executor,journal,binding,enabled,now:()=>clock});
  const server=administrationServer({ca,cert,key,clientFingerprint:new X509Certificate(client).fingerprint256},
    undefined,{execution:admission});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(async()=>{
    await new Promise(resolve=>server.close(resolve));journal.close();await rm(root,{recursive:true,force:true});
  });
  const config={endpoint:`https://127.0.0.1:${server.address().port}/v1/administration`,identity:root};
  return {root,journal,executor,local,plan,approver,config,context,nativeEvent,settled,
    run:(approved=approver)=>invokeExecutionAdmission(config,{approver:approved}),
    effects:()=>effects,reads:()=>reads,deadlines,tick(delta){clock+=delta},revoke(){posting=false},
    end(){active=false;source.abort()},queue(fn){beforeCommit=fn},verification(fn){beforeVerify=fn},
    confirmApprover(record,event){
      return bindExecutionApprover({context,binding,nativeEvent:event,getDiscord:()=>({token:'fixture-only'}),record});
    }};
}

test('real duplex mutual TLS renews exact-operation authority after a queue wait',{timeout:15000},async t=>{
  const f=await fixture(t),entered=deferred(),release=deferred();
  f.queue(async()=>{entered.resolve();await release.promise});
  const result=f.run();
  await entered.promise;
  const before=f.reads();assert.equal(before,6);
  f.tick(5000);release.resolve();
  assert.equal((await result).state,'verified');
  assert.equal(f.reads(),before+3,'fresh Discord reads after the previous grant expired in queue');
  assert.equal(f.effects(),1);
});
test('posting-rights revocation while queued prevents final effect admission',{timeout:15000},async t=>{
  const f=await fixture(t),entered=deferred(),release=deferred();
  f.queue(async()=>{entered.resolve();await release.promise});
  const rejected=assert.rejects(f.run(),/outcome unavailable/);
  await entered.promise;f.revoke();release.resolve();
  await rejected;
  assert.equal((await f.settled.promise).state,'failed');
  assert.equal(f.effects(),0);
});
test('native invocation end cancels a queued remote execution without a late effect',{timeout:15000},async t=>{
  const f=await fixture(t),entered=deferred(),release=deferred();
  f.queue(async()=>{entered.resolve();await release.promise});
  const rejected=assert.rejects(f.run(),/outcome unavailable/);
  await entered.promise;f.end();await rejected;
  assert.equal((await f.settled.promise).state,'failed');
  release.resolve();await new Promise(setImmediate);
  assert.equal(f.effects(),0);
});
test('grant expiry during durable admission leaves unknown without initiating the effect',{timeout:15000},async t=>{
  const f=await fixture(t);
  const begin=f.journal.begin.bind(f.journal);
  t.mock.method(f.journal,'begin',(...args)=>{const result=begin(...args);f.tick(1001);return result});
  assert.equal((await f.run()).state,'unknown');
  assert.equal(f.effects(),0);
});
test('cancellation after effect admission persists unknown and reopening cannot replay it',{timeout:15000},async t=>{
  const f=await fixture(t),entered=deferred(),release=deferred();
  f.verification(async()=>{entered.resolve();await release.promise});
  const rejected=assert.rejects(f.run(),/outcome unavailable/);
  await entered.promise;assert.equal(f.effects(),1);f.end();await rejected;
  assert.equal((await f.settled.promise).state,'unknown');release.resolve();
  const reopened=new AdministrativeJournal(join(f.root,'operations.sqlite'));
  try{
    assert.equal(reopened.get(f.plan.id).state,'unknown');
    const recovery=new AdministrativeExecutor({journal:reopened,target,mutationsEnabled:true,
      handlers:{'player.teleport':{capture(){throw Error('must not capture')},apply(){throw Error('must not replay')},verify(){throw Error('must not verify')}}}});
    const duplicate=await recovery.execute(f.plan.id,f.local);
    assert.equal(duplicate.state,'unknown');assert.equal(duplicate.duplicate,true);assert.equal(f.effects(),1);
  }finally{reopened.close()}
});
test('altered challenge binding and the default-off switch cannot execute effects',{timeout:15000},async t=>{
  const f=await fixture(t);
  const bad={...f.approver,grant:challenge=>f.approver.grant({...challenge,digest:'f'.repeat(64)})};
  await assert.rejects(f.run(bad),/outcome unavailable/);
  assert.equal(f.effects(),0);
  const disabled=await fixture(t,{enabled:false});
  await assert.rejects(disabled.run(),/outcome unavailable/);
  assert.equal(disabled.effects(),0);
});
test('destructive execution is bound to the exact confirming native event',async t=>{
  const f=await fixture(t);
  const plan=await f.executor.propose({origin,slot:1,operation:'player.ban',parameters:{player:'AdminFixture'}},f.local);
  assert.throws(()=>f.confirmApprover(plan,f.nativeEvent),/event unavailable/);
  const confirming={...f.local,origin:{...origin,message:'423456789012345679'}};
  const confirmed=await f.executor.confirm(plan.id,'yes',confirming);
  assert.throws(()=>f.confirmApprover(confirmed,{...f.nativeEvent,origin:confirming.origin}),/event unavailable/);
  const approved=f.confirmApprover(confirmed,{...f.nativeEvent,origin:confirming.origin,confirmationFor:confirmed.id});
  assert.equal((await f.run(approved)).state,'verified');
  assert.equal(f.effects(),1);
});
test('durable cancellation racing a queued admission prevents its effect',{timeout:15000},async t=>{
  const f=await fixture(t),entered=deferred(),release=deferred();
  f.queue(async()=>{entered.resolve();await release.promise});
  const result=f.run();await entered.promise;
  await f.executor.cancel(f.plan.id,{...f.local,origin:{...origin,message:'423456789012345679'}});
  release.resolve();
  assert.equal((await result).state,'cancelled');assert.equal(f.effects(),0);
});
test('wall-clock rollback during admission cannot revive a grant',{timeout:15000},async t=>{
  const f=await fixture(t),begin=f.journal.begin.bind(f.journal);
  t.mock.method(f.journal,'begin',(...args)=>{const result=begin(...args);f.tick(-500);return result});
  assert.equal((await f.run()).state,'unknown');assert.equal(f.effects(),0);
});
test('source wall time is not a backend deadline and the effect gets only the backend challenge remainder',async t=>{
  const f=await fixture(t);
  assert.equal(f.approver.start.version,2);
  assert.equal((await f.run()).state,'verified');
  assert.deepEqual(f.deadlines,[2000],'backend clock 1000, not the source host epoch');
});
test('grant age includes the challenge trip and cannot be renewed at response receipt',{timeout:15000},async t=>{
  const f=await fixture(t),approved={...f.approver,async grant(challenge,signal){
    const grant=await f.approver.grant(challenge,signal);f.tick(1001);return grant;
  }};
  await assert.rejects(f.run(approved),/outcome unavailable/);
  assert.equal(f.journal.get(f.plan.id).state,'requested');assert.equal(f.effects(),0);
});
test('monotonic expiry still rejects after a blocking fsync-sized delay with frozen wall time',{timeout:15000},async t=>{
  const f=await fixture(t),begin=f.journal.begin.bind(f.journal);
  t.mock.method(f.journal,'begin',(...args)=>{
    const result=begin(...args);
    // Deliberate synchronous fault injection: backend wall time stays at 1000.
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,1100);
    return result;
  });
  assert.equal((await f.run()).state,'unknown');assert.equal(f.effects(),0);
  assert.deepEqual(f.deadlines,[]);
});
test('the source refuses reused challenges, extended budgets and foreign confirmation namespaces',async t=>{
  const f=await fixture(t);
  const challenge={type:'authorize',operationId:f.plan.id,digest:f.approver.start.digest,
    challengeId:'a'.repeat(64),budgetMillis:1000};
  const grant=await f.approver.grant(challenge);
  assert.deepEqual(Object.keys(grant).sort(),['type','operationId','digest','challengeId','validForMillis'].sort());
  await assert.rejects(f.approver.grant(challenge),/challenge unavailable/);
  await assert.rejects(f.approver.grant({...challenge,challengeId:'b'.repeat(64),budgetMillis:1001}),/challenge unavailable/);
  const proposed=await f.executor.propose({origin,slot:1,operation:'player.ban',parameters:{player:'AdminFixture'}},f.local);
  const confirming={...f.local,origin:{...origin,message:'423456789012345679'}};
  const record=await f.executor.confirm(proposed.id,'yes',confirming);
  assert.throws(()=>f.confirmApprover(record,{...f.nativeEvent,origin:confirming.origin,
    confirmationFor:record.id,confirmationNamespace:'schedule'}),/event unavailable/);
  assert.equal(f.effects(),0);
});
test('the backend rejects a source-scope substitution and old absolute-clock start frames',async t=>{
  const f=await fixture(t);
  for(const start of [
    {...f.approver.start,source:{...f.approver.start.source,account:'foreign'}},
    {...f.approver.start,version:1}
  ])await assert.rejects(f.run({...f.approver,start}),/outcome unavailable/);
  assert.equal(f.effects(),0);
});
