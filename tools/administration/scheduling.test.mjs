import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,realpath,rm,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {fileURLToPath} from 'node:url';
import {DatabaseSync} from 'node:sqlite';
import {AdministrativeScheduler} from '../../companion/src/administration/scheduling.mjs';

const binding={guild:'1000000000000000001',channel:'2000000000000000001',agent:'zeus',account:'default'};
const target={server:'VoiceSurvival',worldId:'00000000-0000-4000-8000-000000000001'};
const origin={platform:'discord',guild:binding.guild,channel:binding.channel,sender:'323456789012345678',message:'423456789012345678'};
const timing={startAt:2000,repeatEveryMillis:0,maxOccurrences:1};
const deferred=()=>{let resolve;return {promise:new Promise(r=>{resolve=r}),resolve:()=>resolve()}};
async function fixture(t,{enabled=true}={}){
  const root=await realpath(await mkdtemp(join(tmpdir(),'ws-schedule-'))),path=join(root,'schedules.sqlite');
  let clock=1000,posting=true,value=0,effects=0,reads=0,queue=async()=>{},verify=async()=>{};
  const handlers={'world.time.set':{
    capture(){return {target,state:{value}}},
    async apply(parameters,{commit}){await queue();return commit(admit=>admit({target,state:{value}},()=>{
      effects++;value=parameters.ticks;return {applied:true};
    }))},
    async verify(){await verify();return {verified:true,target,observation:{value}}}
  }};
  t.mock.method(globalThis,'fetch',async url=>{
    reads++;
    if(url.endsWith('/channels/'+binding.channel))return Response.json({id:binding.channel,type:0,guild_id:binding.guild,permission_overwrites:[]});
    if(url.endsWith('/guilds/'+binding.guild))return Response.json({id:binding.guild,roles:[{id:binding.guild,permissions:posting?'3072':'1024'}]});
    return Response.json({user:{id:origin.sender},roles:[]});
  });
  const options={path,binding,target,handlers,capabilityRevision:'a'.repeat(64),
    getDiscord:()=>({token:'fixture-only'}),now:()=>clock,enabled};
  let scheduler=new AdministrativeScheduler(options);
  t.after(async()=>{scheduler?.close();await rm(root,{recursive:true,force:true})});
  const authority={origin,assertCurrent(){},async authorize(){}};
  return {root,path,handlers,options,authority,get scheduler(){return scheduler},reads:()=>reads,effects:()=>effects,
    setTime(at){clock=at},revoke(){posting=false},restore(){posting=true},queue(fn){queue=fn},verify(fn){verify=fn},
    async propose(overrides={},actor=authority){
      return scheduler.propose({operation:'world.time.set',parameters:{dimension:'minecraft:overworld',ticks:1000},timing,...overrides},actor);
    },
    async confirm(proposal,text='yes'){
      return scheduler.confirm(proposal.schedule.id,text,{...authority,origin:{...origin,message:'423456789012345679'}});
    },
    reopen(){scheduler.close();scheduler=new AdministrativeScheduler(options)},
    close(){scheduler.close();scheduler=undefined}
  };
}

test('durable explicit delegation needs human confirmation and survives service reopen without fabricated events',async t=>{
  const f=await fixture(t),proposal=await f.propose();
  assert.deepEqual((await f.scheduler.tick()).results,[]);
  await f.confirm(proposal);f.reopen();f.setTime(2000);
  const result=await f.scheduler.tick();
  assert.equal(result.results[0].state,'verified');assert.equal(f.effects(),1);assert.equal(f.reads(),6);
  assert.equal(result.results[0].result.sourceEvent,'423456789012345679');
  assert.match(result.results[0].id,/^[a-f0-9]{64}$/);
  assert.deepEqual((await f.scheduler.tick()).results,[]);assert.equal(f.effects(),1);
});
test('recurrences have distinct durable occurrence identities and fresh requester checks each time',async t=>{
  const f=await fixture(t),proposal=await f.propose({timing:{startAt:2000,repeatEveryMillis:60000,maxOccurrences:2}});
  await f.confirm(proposal);f.setTime(2000);
  const first=(await f.scheduler.tick()).results[0];
  f.reopen();f.setTime(62000);
  const second=(await f.scheduler.tick()).results[0];
  assert.notEqual(first.id,second.id);assert.equal(f.effects(),2);assert.equal(f.reads(),12);
  assert.deepEqual((await f.scheduler.tick()).results,[]);
});
test('posting revocation while queued is checked again at admission and pauses future occurrences',async t=>{
  const f=await fixture(t),proposal=await f.propose({timing:{startAt:2000,repeatEveryMillis:60000,maxOccurrences:2}});
  await f.confirm(proposal);f.setTime(2000);
  const entered=deferred(),release=deferred();f.queue(async()=>{entered.resolve();await release.promise});
  const tick=f.scheduler.tick();await entered.promise;f.revoke();release.resolve();
  assert.equal((await tick).results[0].state,'failed');assert.equal(f.effects(),0);
  f.restore();f.setTime(62000);assert.deepEqual((await f.scheduler.tick()).results,[]);
});
test('an authorized channel poster can cancel a queued delegation and no retained commit can execute',async t=>{
  const f=await fixture(t),proposal=await f.propose();await f.confirm(proposal);f.setTime(2000);
  const entered=deferred(),release=deferred();f.queue(async()=>{entered.resolve();await release.promise});
  const tick=f.scheduler.tick();await entered.promise;
  await f.scheduler.cancel(proposal.schedule.id,{...f.authority,origin:{...origin,sender:'323456789012345679',message:'423456789012345680'}});
  release.resolve();assert.equal((await tick).results[0].state,'cancelled');assert.equal(f.effects(),0);
});
test('outage-missed occurrences are skipped and clock rollback cannot revive them',async t=>{
  const f=await fixture(t),proposal=await f.propose();await f.confirm(proposal);
  f.setTime(8000);assert.equal((await f.scheduler.tick()).results[0].state,'missed');
  f.reopen();f.setTime(2000);assert.deepEqual((await f.scheduler.tick()).results,[]);assert.equal(f.effects(),0);
});
test('two worker instances cannot claim or execute the same occurrence twice',async t=>{
  const f=await fixture(t),proposal=await f.propose();await f.confirm(proposal);f.setTime(2000);
  const entered=deferred(),release=deferred();f.queue(async()=>{entered.resolve();await release.promise});
  const first=f.scheduler.tick();await entered.promise;
  const other=new AdministrativeScheduler(f.options);
  try{assert.deepEqual((await other.tick()).results,[])}finally{other.close()}
  release.resolve();assert.equal((await first).results[0].state,'verified');assert.equal(f.effects(),1);
});
test('schedule arguments cannot create unbounded, implicit-timezone or arbitrary operation authority',async t=>{
  const f=await fixture(t);
  for(const input of [
    {operation:'service.restart'}, {parameters:{dimension:'minecraft:overworld',ticks:1000,command:'stop'}},
    {timing:{startAt:2000,repeatEveryMillis:1,maxOccurrences:2}},
    {timing:{startAt:2000,repeatEveryMillis:0,maxOccurrences:1000}},
    {timing:{startAt:'tomorrow 3am',repeatEveryMillis:0,maxOccurrences:1}}
  ])await assert.rejects(f.propose(input));
  const proposal=await f.propose();
  await assert.rejects(f.scheduler.confirm(proposal.schedule.id,'yes',{...f.authority,
    origin:{...origin,sender:'323456789012345679',message:'423456789012345679'}}));
});
test('scheduler is effect-disabled by default',async t=>{
  const f=await fixture(t,{enabled:false}),proposal=await f.propose();await f.confirm(proposal);f.setTime(2000);
  assert.equal((await f.scheduler.tick()).enabled,false);assert.equal(f.effects(),0);
});
test('late or expired confirmations cannot revive a past schedule, including after clock rollback',async t=>{
  const f=await fixture(t),proposal=await f.propose();
  f.setTime(2000);await assert.rejects(f.confirm(proposal),/confirmation/);
  f.setTime(302000);await assert.rejects(f.confirm(proposal),/confirmation/);
  f.reopen();f.setTime(1000);await assert.rejects(f.confirm(proposal),/confirmation/);
  assert.deepEqual((await f.scheduler.tick()).results,[]);assert.equal(f.effects(),0);
});
test('bare yes cannot choose between pending delegations but explicit native confirmation can',async t=>{
  const f=await fixture(t),first=await f.propose();
  await f.propose({}, {...f.authority,origin:{...origin,message:'423456789012345679'}});
  const confirming={...f.authority,origin:{...origin,message:'423456789012345680'}};
  await assert.rejects(f.scheduler.confirm(first.schedule.id,'yes',confirming),/ambiguous/);
  assert.equal((await f.scheduler.confirm(first.schedule.id,'confirm '+first.schedule.id,confirming)).state,'active');
});
test('asynchronous human permission checks cannot transfer a delegation to a changed sender',async t=>{
  const f=await fixture(t),authority={origin:{...origin},assertCurrent(){},async authorize(){
    this.origin.sender='323456789012345679';
  }};
  await assert.rejects(f.propose({},authority),/requester changed/);
});
test('a capability upgrade cannot inherit a delegation for different qualified code',async t=>{
  const f=await fixture(t),proposal=await f.propose();await f.confirm(proposal);f.setTime(2000);
  const upgraded=new AdministrativeScheduler({...f.options,capabilityRevision:'b'.repeat(64)});
  try{
    const outcome=(await upgraded.tick()).results[0];
    assert.equal(outcome.state,'failed');assert.match(outcome.result.reason,/revision changed/);
    assert.equal(f.effects(),0);
  }finally{upgraded.close()}
});
test('a different account or agent cannot reopen a bound schedule store',async t=>{
  const f=await fixture(t),proposal=await f.propose();await f.confirm(proposal);f.setTime(2000);
  for(const changed of [{account:'other-account'},{agent:'other-agent'}]){
    let foreign;
    try{
      assert.throws(()=>{foreign=new AdministrativeScheduler({...f.options,binding:{...binding,...changed}})},
        /Schedule store binding mismatch/);
    }finally{foreign?.close()}
  }
  assert.equal(f.effects(),0);
  assert.equal((await f.scheduler.tick()).results[0].state,'verified');
});
test('foreign workers cannot cancel, recover or advance the clock of another target store',async t=>{
  const f=await fixture(t),proposal=await f.propose();await f.confirm(proposal);
  for(const changed of [
    {binding:{...binding,guild:'1000000000000000002'}},
    {binding:{...binding,channel:'2000000000000000002'}},
    {target:{...target,worldId:'00000000-0000-4000-8000-000000000002'}}
  ]){
    let foreign;
    try{
      assert.throws(()=>{foreign=new AdministrativeScheduler({...f.options,...changed,now:()=>999999})},
        /Schedule store binding mismatch/);
    }finally{foreign?.close()}
  }
  f.setTime(2000);assert.equal((await f.scheduler.tick()).results[0].state,'verified');assert.equal(f.effects(),1);
});
test('legacy unbound stores are not silently adopted or resumed',async t=>{
  const f=await fixture(t),proposal=await f.propose();await f.confirm(proposal);f.close();
  const db=new DatabaseSync(f.path);
  try{
    db.exec('DELETE FROM schedule_binding');
    assert.throws(()=>new AdministrativeScheduler(f.options),/Unbound schedule store requires owner reconciliation/);
    assert.equal(db.prepare('SELECT count(*) n FROM schedule_binding').get().n,0);
    assert.equal(db.prepare('SELECT state FROM occurrences').get().state,'pending');
  }finally{db.close()}
  assert.equal(f.effects(),0);
});
test('cancelling after admission reports unknown instead of pretending to undo the effect',async t=>{
  const f=await fixture(t),proposal=await f.propose();await f.confirm(proposal);f.setTime(2000);
  const entered=deferred(),release=deferred();f.verify(async()=>{entered.resolve();await release.promise});
  const tick=f.scheduler.tick();await entered.promise;assert.equal(f.effects(),1);
  await f.scheduler.cancel(proposal.schedule.id,{...f.authority,origin:{...origin,message:'423456789012345680'}});
  assert.equal((await tick).results[0].state,'unknown');release.resolve();assert.equal(f.effects(),1);
});
test('crash after effect admission recovers unknown and never replays it',{timeout:15000},async t=>{
  const f=await fixture(t),proposal=await f.propose();await f.confirm(proposal);f.close();
  const child=spawn(process.execPath,[fileURLToPath(new URL('./schedule-crash-fixture.mjs',import.meta.url)),f.path],
    {stdio:['ignore','ignore','pipe','ipc']});
  t.after(()=>{if(child.exitCode===null&&child.signalCode===null)child.kill('SIGKILL')});
  const [message]=await once(child,'message');
  assert.equal(message.stage,'effect_applied');
  const exited=once(child,'exit');child.kill('SIGKILL');await exited;
  const recovered=new AdministrativeScheduler({...f.options,now:()=>2000});
  try{
    assert.equal(recovered.recoverInterrupted().length,1);
    assert.deepEqual((await recovered.tick()).results,[]);
    const status=await recovered.status(proposal.schedule.id,f.authority);
    assert.equal(status.schedule.state,'paused');assert.equal(status.occurrences[0].state,'unknown');
    assert.equal(await readFile(join(f.root,'effect-count'),'utf8'),'1');
  }finally{recovered.close()}
});
