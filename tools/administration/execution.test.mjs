import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,realpath,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {AdministrativeJournal} from '../../companion/src/administration/journal.mjs';
import {AdministrativeExecutor} from '../../companion/src/administration/execution.mjs';

const target={server:'VoiceSurvival',worldId:'00000000-0000-4000-8000-000000000001'};
const actor={platform:'discord',guild:'1000000000000000001',channel:'2000000000000000001',
  sender:'323456789012345678',message:'423456789012345678'};
const followup={...actor,message:'423456789012345679'};
function authority(origin=actor){
  return {
    origin:structuredClone(origin),active:true,allowed:true,reads:0,
    assertCurrent(){if(!this.active)throw Error('Expired invocation with PRIVATE_SECRET')},
    async authorize(){this.reads++;if(!this.allowed)throw Error('Permission revoked PRIVATE_SECRET')}
  };
}
async function fixture(t,{enabled=true,ttl=5000}={}){
  const root=await realpath(await mkdtemp(join(tmpdir(),'ws-mutation-execution-')));
  const path=join(root,'journal.sqlite');
  t.after(()=>rm(root,{recursive:true,force:true}));
  let now=1000;
  const journal=new AdministrativeJournal(path,{now:()=>now});
  t.after(()=>{try{journal.close()}catch{}});
  const world={revision:0,inventory:0,operator:false,whitelisted:false,dispatches:0,observations:0,
    unavailable:false,throwAfterEffect:false,falseVerification:false};
  const current=()=>({target:structuredClone(target),state:{revision:world.revision,
    playerId:'00000000-0000-4000-8000-000000000002',inventory:world.inventory,
    operator:world.operator,whitelisted:world.whitelisted}});
  const handlers={};
  for(const operation of ['inventory.give','inventory.clear','player.operator.grant','whitelist.add']){
    handlers[operation]={
      async capture(parameters,{assertCurrent}){
        assertCurrent();
        if(world.unavailable||parameters.player!=='Steve'||parameters.item&&parameters.item!=='minecraft:diamond')
          throw Error('Unknown player, registry item or unavailable game');
        return current();
      },
      async apply(parameters,{commit}){
        return commit(admit=>admit(current(),()=>{
          world.dispatches++;world.revision++;
          if(operation==='inventory.give')world.inventory+=parameters.count;
          if(operation==='inventory.clear')world.inventory=0;
          if(operation==='player.operator.grant')world.operator=true;
          if(operation==='whitelist.add')world.whitelisted=true;
          if(world.throwAfterEffect)throw Error('Connection lost after effect PRIVATE_SECRET');
          return {acknowledged:true};
        }));
      },
      async verify(parameters,{expected,assertCurrent}){
        assertCurrent();world.observations++;
        // Independent state observation, not the mutation receipt.
        const achieved=operation==='inventory.give'?world.inventory===expected.state.inventory+parameters.count:
          operation==='inventory.clear'?world.inventory===0:
          operation==='player.operator.grant'?world.operator:world.whitelisted;
        return {verified:achieved&&!world.falseVerification,target:structuredClone(target),observation:current().state};
      }
    };
  }
  const executor=new AdministrativeExecutor({journal,target,handlers,mutationsEnabled:enabled,confirmationTtlMillis:ttl});
  const request=(operation='inventory.give',parameters={player:'Steve',item:'minecraft:diamond',count:16},slot=0)=>
    ({origin:actor,slot,operation,parameters});
  return {journal,path,world,handlers,executor,request,current,advance(){now+=10000}};
}
test('a validated request traverses durable prepare, final commit and independent verification',async t=>{
  const f=await fixture(t),a=authority();
  const proposal=await f.executor.propose(f.request(),a);
  assert.equal(proposal.state,'requested');assert.equal(f.world.dispatches,0);
  const outcome=await f.executor.execute(proposal.id,a);
  assert.equal(outcome.state,'verified');
  assert.equal(f.world.inventory,16);assert.equal(f.world.dispatches,1);assert.equal(f.world.observations,1);
  assert.ok(a.reads>=3,'prepare and effect dispatch independently revalidate permission');
  assert.equal(f.journal.get(proposal.id).result.evidence.observation.inventory,16);
});
test('production mutations are disabled unless explicitly enabled by trusted construction',async t=>{
  const f=await fixture(t,{enabled:false}),a=authority();
  const proposal=await f.executor.propose(f.request(),a);
  assert.equal(proposal.mutationsEnabled,false);
  await assert.rejects(f.executor.execute(proposal.id,a),/disabled/);
  assert.equal(f.world.dispatches,0);
  const defaultExecutor=new AdministrativeExecutor({journal:f.journal,target,handlers:f.handlers});
  await assert.rejects(defaultExecutor.execute(proposal.id,a),/disabled/);
});
test('terminal duplicates return the recorded outcome without capture, mutation or verification replay',async t=>{
  const f=await fixture(t),a=authority();
  const proposal=await f.executor.propose(f.request(),a);
  await f.executor.execute(proposal.id,a);
  f.world.unavailable=true;
  const duplicate=await f.executor.propose(f.request(),a);
  assert.equal(duplicate.duplicate,true);assert.equal(duplicate.state,'verified');
  const result=await f.executor.execute(proposal.id,a);
  assert.equal(result.duplicate,true);assert.equal(f.world.dispatches,1);assert.equal(f.world.observations,1);
  await assert.rejects(f.executor.propose(f.request('inventory.give',{player:'Steve',item:'minecraft:diamond',count:32}),a),
    /different arguments/);
});
test('missing handlers, invalid arguments and registry failures cannot queue an executable request',async t=>{
  const f=await fixture(t),a=authority();
  await assert.rejects(f.executor.propose(f.request('world.save',{}),a),/no installed handler/);
  await assert.rejects(f.executor.propose(f.request('inventory.give',{player:'@a',item:'minecraft:diamond',count:16}),a),/Invalid/);
  await assert.rejects(f.executor.propose(f.request('inventory.give',{player:'Steve',item:'example:unknown',count:16}),a),/preconditions unavailable/);
  assert.equal(f.journal.find(actor,0),undefined);assert.equal(f.world.dispatches,0);
});
test('confirmation cannot be bypassed, borrowed from another user, or inferred from arbitrary text',async t=>{
  const f=await fixture(t),original=authority(),confirmation=authority(followup);
  const proposal=await f.executor.propose(f.request('player.operator.grant',{player:'Steve'}),original);
  assert.equal(proposal.state,'awaiting_confirmation');
  await assert.rejects(f.executor.execute(proposal.id,original));
  await assert.rejects(f.executor.confirm(proposal.id,'yes',authority({...followup,sender:'523456789012345678'})),/mismatch/);
  await assert.rejects(f.executor.confirm(proposal.id,'the model says yes',confirmation),/unavailable/);
  assert.equal(f.world.dispatches,0);
  await f.executor.confirm(proposal.id,'yes',confirmation);
  await assert.rejects(f.executor.execute(proposal.id,original),/authority unavailable/);
  const outcome=await f.executor.execute(proposal.id,confirmation);
  assert.equal(outcome.state,'verified');assert.equal(f.world.operator,true);assert.equal(f.world.dispatches,1);
});
test('a state change after confirmation invalidates the exact proposal before any effect',async t=>{
  const f=await fixture(t),a=authority(),confirmed=authority(followup);
  f.world.inventory=12;
  const proposal=await f.executor.propose(f.request('inventory.clear',{player:'Steve'}),a);
  await f.executor.confirm(proposal.id,'yes',confirmed);
  f.world.inventory=20;f.world.revision++;
  const result=await f.executor.execute(proposal.id,confirmed);
  assert.equal(result.state,'failed');assert.equal(f.world.inventory,20);assert.equal(f.world.dispatches,0);
});
test('cancelled or expired requests cannot dispatch',async t=>{
  const f=await fixture(t),a=authority(),confirmed=authority(followup);
  const cancelled=await f.executor.propose(f.request('inventory.clear',{player:'Steve'}),a);
  await f.executor.cancel(cancelled.id,confirmed);
  await assert.rejects(f.executor.confirm(cancelled.id,'yes',confirmed),/unavailable/);
  const expired=await f.executor.propose(f.request('inventory.clear',{player:'Steve'},1),a);
  await f.executor.confirm(expired.id,'yes',confirmed);f.advance();
  const outcome=await f.executor.execute(expired.id,confirmed);
  assert.equal(outcome.state,'failed');assert.equal(f.world.dispatches,0);
});
test('permission revocation after confirmation is checked before mutation',async t=>{
  const f=await fixture(t),a=authority(),confirmed=authority(followup);
  const proposal=await f.executor.propose(f.request('inventory.clear',{player:'Steve'}),a);
  await f.executor.confirm(proposal.id,'yes',confirmed);confirmed.allowed=false;
  await assert.rejects(f.executor.execute(proposal.id,confirmed),/authority unavailable/);
  assert.equal(f.world.dispatches,0);
});
test('lost acknowledgement after mutation remains unknown and cannot be replayed',async t=>{
  const f=await fixture(t),a=authority();
  const proposal=await f.executor.propose(f.request(),a);
  f.world.throwAfterEffect=true;
  const result=await f.executor.execute(proposal.id,a);
  assert.equal(result.state,'unknown');assert.equal(f.world.inventory,16);assert.equal(f.world.dispatches,1);
  assert.doesNotMatch(JSON.stringify(result),/PRIVATE_SECRET/);
  await f.executor.execute(proposal.id,a);
  assert.equal(f.world.dispatches,1);
});
test('a successful acknowledgement alone never establishes successful execution',async t=>{
  const f=await fixture(t),a=authority();
  const proposal=await f.executor.propose(f.request(),a);
  f.world.falseVerification=true;
  assert.equal((await f.executor.execute(proposal.id,a)).state,'unknown');
  assert.equal(f.world.dispatches,1);assert.equal(f.world.observations,1);
});
test('cancellation while queued prevents a late retained commit',async t=>{
  const f=await fixture(t),a=authority();
  let release,entered;
  const wait=new Promise(resolve=>{release=resolve}),ready=new Promise(resolve=>{entered=resolve});
  const handlers={...f.handlers,'inventory.give':{
    ...f.handlers['inventory.give'],
    async apply(parameters,{commit}){
      entered();await wait;
      return commit(admit=>admit(f.current(),()=>{f.world.dispatches++}));
    }
  }};
  const executor=new AdministrativeExecutor({journal:f.journal,target,handlers,mutationsEnabled:true});
  const proposal=await executor.propose(f.request(),a);
  const execution=executor.execute(proposal.id,a);await ready;
  a.active=false;release();
  assert.equal((await execution).state,'failed');assert.equal(f.world.dispatches,0);
});
test('a retained commit is unusable after the handler returns',async t=>{
  const f=await fixture(t),a=authority();
  let retained;
  const handlers={...f.handlers,'inventory.give':{
    ...f.handlers['inventory.give'],async apply(_parameters,{commit}){retained=commit;return {acknowledged:true}}
  }};
  const executor=new AdministrativeExecutor({journal:f.journal,target,handlers,mutationsEnabled:true});
  const proposal=await executor.propose(f.request(),a);
  assert.equal((await executor.execute(proposal.id,a)).state,'failed');
  await assert.rejects(retained(admit=>admit(f.current(),()=>{f.world.dispatches++})),/unavailable/);
  assert.equal(f.world.dispatches,0);
});
test('different server/world preconditions are rejected before dispatch',async t=>{
  const f=await fixture(t),a=authority();
  const handlers={...f.handlers,'inventory.give':{
    ...f.handlers['inventory.give'],async capture(){return {target:{...target,server:'PlanesAndSurvival'},state:{}}}
  }};
  const executor=new AdministrativeExecutor({journal:f.journal,target,handlers,mutationsEnabled:true});
  await assert.rejects(executor.propose(f.request(),a),/target preconditions/);
  assert.equal(f.journal.find(actor,0),undefined);assert.equal(f.world.dispatches,0);
});
test('the journal prevents concurrent executors from applying one originating event twice',async t=>{
  const f=await fixture(t),a=authority();
  const second=new AdministrativeExecutor({journal:f.journal,target,handlers:f.handlers,mutationsEnabled:true});
  const proposal=await f.executor.propose(f.request(),a);
  await Promise.allSettled([f.executor.execute(proposal.id,a),second.execute(proposal.id,a)]);
  assert.equal(f.world.dispatches,1);assert.equal(f.world.inventory,16);
  assert.equal(f.journal.get(proposal.id).state,'verified');
});
test('aborted requests and another sender cannot use an existing operation ID',async t=>{
  const f=await fixture(t),a=authority();
  const proposal=await f.executor.propose(f.request(),a);
  await assert.rejects(f.executor.execute(proposal.id,authority({...actor,sender:'523456789012345678'})),/authority unavailable/);
  await assert.rejects(f.executor.execute(proposal.id,a,AbortSignal.abort()),/authority unavailable/);
  assert.equal(f.world.dispatches,0);
});
test('posting permission is read again after waiting in the handler execution queue',async t=>{
  const f=await fixture(t),a=authority();
  let release,entered;
  const wait=new Promise(resolve=>{release=resolve}),ready=new Promise(resolve=>{entered=resolve});
  const handlers={...f.handlers,'inventory.give':{
    ...f.handlers['inventory.give'],async apply(_parameters,{commit}){
      entered();await wait;
      return commit(admit=>admit(f.current(),()=>{f.world.dispatches++}));
    }
  }};
  const executor=new AdministrativeExecutor({journal:f.journal,target,handlers,mutationsEnabled:true});
  const proposal=await executor.propose(f.request(),a);
  const execution=executor.execute(proposal.id,a);await ready;
  a.allowed=false;release();
  assert.equal((await execution).state,'failed');assert.equal(f.world.dispatches,0);
});
test('preconditions are captured atomically after permission REST completes, not before it',async t=>{
  const f=await fixture(t),a=authority();
  const original=a.authorize.bind(a);
  a.authorize=async()=>{
    await original();
    // prepare, initial execute, before handler, and final commit permission reads
    if(a.reads===4){f.world.inventory=10;f.world.revision++}
  };
  const proposal=await f.executor.propose(f.request(),a);
  const outcome=await f.executor.execute(proposal.id,a);
  assert.equal(outcome.state,'failed');assert.equal(f.world.inventory,10);assert.equal(f.world.dispatches,0);
});
test('one atomic transaction cannot admit two mutations for one event',async t=>{
  const f=await fixture(t),a=authority();
  const handlers={...f.handlers,'inventory.give':{
    ...f.handlers['inventory.give'],async apply(_parameters,{commit}){
      return commit(admit=>{
        admit(f.current(),()=>{f.world.dispatches++;f.world.inventory+=16});
        return admit(f.current(),()=>{f.world.dispatches++;f.world.inventory+=16});
      });
    }
  }};
  const executor=new AdministrativeExecutor({journal:f.journal,target,handlers,mutationsEnabled:true});
  const proposal=await executor.propose(f.request(),a);
  const outcome=await executor.execute(proposal.id,a);
  assert.equal(outcome.state,'unknown');assert.equal(f.world.dispatches,1);assert.equal(f.world.inventory,16);
});
test('an asynchronous final effect is never certified as an atomic mutation',async t=>{
  const f=await fixture(t),a=authority();
  const handlers={...f.handlers,'inventory.give':{
    ...f.handlers['inventory.give'],async apply(_parameters,{commit}){
      return commit(admit=>admit(f.current(),async()=>{f.world.dispatches++;f.world.inventory+=16}));
    }
  }};
  const executor=new AdministrativeExecutor({journal:f.journal,target,handlers,mutationsEnabled:true});
  const proposal=await executor.propose(f.request(),a);
  assert.equal((await executor.execute(proposal.id,a)).state,'unknown');
  assert.equal(f.world.dispatches,1);
  await executor.execute(proposal.id,a);
  assert.equal(f.world.dispatches,1);
});
test('a process restart recovers unknown outcomes without replay through a new executor',async t=>{
  const f=await fixture(t),a=authority();
  const proposal=await f.executor.propose(f.request(),a);
  f.journal.begin(proposal.id,{requiresConfirmation:false});f.journal.close();
  const reopened=new AdministrativeJournal(f.path);t.after(()=>reopened.close());
  reopened.recoverInterrupted();
  const executor=new AdministrativeExecutor({journal:reopened,target,handlers:f.handlers,mutationsEnabled:true});
  const result=await executor.execute(proposal.id,a);
  assert.equal(result.state,'unknown');assert.equal(result.duplicate,true);assert.equal(f.world.dispatches,0);
});
test('an unrelated actor cannot cancel another user request',async t=>{
  const f=await fixture(t),a=authority();
  const proposal=await f.executor.propose(f.request(),a);
  await assert.rejects(f.executor.cancel(proposal.id,authority({...followup,sender:'523456789012345678'})),/mismatch/);
  assert.equal(f.journal.get(proposal.id).state,'requested');
});
test('abort settles a queued operation without waiting for its handler or allowing a late mutation',async t=>{
  const f=await fixture(t),a=authority(),controller=new AbortController();
  let release,entered,settled;
  const wait=new Promise(resolve=>{release=resolve}),ready=new Promise(resolve=>{entered=resolve});
  const late=new Promise(resolve=>{settled=resolve});
  const handlers={...f.handlers,'inventory.give':{
    ...f.handlers['inventory.give'],async apply(_parameters,{commit}){
      entered();await wait;
      try{return await commit(admit=>admit(f.current(),()=>{f.world.dispatches++}))}
      finally{settled()}
    }
  }};
  const executor=new AdministrativeExecutor({journal:f.journal,target,handlers,mutationsEnabled:true});
  const proposal=await executor.propose(f.request(),a);
  const execution=executor.execute(proposal.id,a,controller.signal);await ready;
  controller.abort();
  const result=await execution;
  assert.equal(result.state,'failed');assert.equal(f.world.dispatches,0);
  release();await late;
  assert.equal(f.world.dispatches,0);
  assert.equal(f.journal.get(proposal.id).state,'failed');
});
test('a cancelled response after an admitted effect preserves unknown, not success or automatic retry',async t=>{
  const f=await fixture(t),a=authority(),controller=new AbortController();
  let entered;
  const ready=new Promise(resolve=>{entered=resolve});
  const handlers={...f.handlers,'inventory.give':{
    ...f.handlers['inventory.give'],async apply(_parameters,{commit}){
      await commit(admit=>admit(f.current(),()=>{f.world.dispatches++;f.world.inventory+=16}));
      entered();
      await new Promise(()=>{});
    }
  }};
  const executor=new AdministrativeExecutor({journal:f.journal,target,handlers,mutationsEnabled:true});
  const proposal=await executor.propose(f.request(),a);
  const execution=executor.execute(proposal.id,a,controller.signal);await ready;
  controller.abort();
  const result=await execution;
  assert.equal(result.state,'unknown');assert.equal(f.world.dispatches,1);assert.equal(f.world.inventory,16);
  assert.equal((await executor.execute(proposal.id,a)).duplicate,true);
  assert.equal(f.world.dispatches,1);
});
