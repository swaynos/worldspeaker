import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync,spawnSync} from 'node:child_process';
import {mkdtempSync,rmSync,readFileSync,writeFileSync,readdirSync,realpathSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createTypedPolicyOwner,prohibitionArguments} from '../../economy/src/typed-policy.mjs';
import {prepareRuntimeRoot,loadOperatorConfig,replaceExchangePolicy} from '../../economy/src/config.mjs';
import {configurationWriter} from '../../economy/src/config-writer.mjs';
import {createEconomyPolicyHandlers} from '../../companion/src/administration/economy-policy-handler.mjs';
import {AdministrativeExecutor} from '../../companion/src/administration/execution.mjs';
import {AdministrativeJournal} from '../../companion/src/administration/journal.mjs';

const target={server:'VoiceSurvival',worldId:'00000000-0000-4000-8000-000000000003'};
const operation='economy.prohibition.set';
const args={item:'minecraft:diamond',direction:'offering',prohibited:true};
async function fixture(t,options={}){
  const parent=realpathSync(mkdtempSync(join(tmpdir(),'administration-economy-'))),root=join(parent,'workspace');
  execFileSync(process.execPath,['economy/test/prepare-player-runtime.mjs',root],{stdio:'pipe'});
  let journal=new AdministrativeJournal(join(root,'operations.sqlite'));
  const state=()=>journal,ownerOptions={root,target,enabled:options.enabled??true,
    ...(options.monotonicNow?{monotonicNow:options.monotonicNow}:{}),
    journalState:id=>state().get(id).state,assertSourceQuiescent:()=>state().assertOperationLaneAvailable(operation)};
  let owner=await createTypedPolicyOwner(ownerOptions),posting=true,message=423456789012499000n;
  function actor(){
    return {origin:{platform:'discord',guild:'1000000000000000001',channel:'2000000000000000001',
      sender:'323456789012345678',message:String(++message)},assertCurrent(){},
      async authorize(){if(!posting)throw Error('Current posting permission revoked')}};
  }
  const wrap=base=>({...base,async prepare(value){
    const prepared=await base.prepare(value);options.afterPrepare?.();
    return {...prepared,commit(...values){
      const result=prepared.commit(...values);
      if(options.loseAck)throw Error('Fixture lost post-effect acknowledgment');
      return result;
    }};
  }});
  let engine=new AdministrativeExecutor({journal,target,mutationsEnabled:true,handlers:createEconomyPolicyHandlers({owner:wrap(owner)})});
  async function propose(value=args){
    const authority=actor();return {record:await engine.propose({origin:authority.origin,slot:0,operation,parameters:value},authority),authority};
  }
  async function confirm(record){
    const authority=actor();return {record:await engine.confirm(record.id,'yes',authority),authority};
  }
  const f={root,actor,propose,confirm,get journal(){return journal},get owner(){return owner},get engine(){return engine},
    revoke(){posting=false},
    async change(value=args){const proposed=await propose(value),confirmed=await confirm(proposed.record);
      return engine.execute(confirmed.record.id,confirmed.authority)},
    async reopen(){
      journal.close();journal=new AdministrativeJournal(join(root,'operations.sqlite'));journal.recoverInterrupted();
      owner=await createTypedPolicyOwner(ownerOptions);
      engine=new AdministrativeExecutor({journal,target,mutationsEnabled:true,handlers:createEconomyPolicyHandlers({owner})});
    }};
  t.after(()=>{journal.close();rmSync(parent,{recursive:true,force:true})});
  return f;
}
const policyPath=f=>join(f.root,'config/exchange/policy.json');
const policy=f=>JSON.parse(readFileSync(policyPath(f),'utf8'));
const owned=f=>policy(f).prohibitions.filter(row=>row.id.startsWith('administration-'));
function assessInFreshProcess(root,item='minecraft:diamond'){
  const source=`import {assessWorkspace} from './economy/src/operator.mjs';
    const stack=[{id:process.argv[2],count:'1'}];
    const value=await assessWorkspace(process.argv[1],{offering:stack,reward:stack},{requireActive:true});
    console.log(JSON.stringify({offering:value.offering.outcome,reward:value.reward.outcome}));`;
  return JSON.parse(execFileSync(process.execPath,['--input-type=module','-e',source,root,item],{encoding:'utf8',stdio:['ignore','pipe','pipe']}));
}

test('typed economy prohibition rejects coercion, paths, selectors, command strings and trading controls',()=>{
  for(const value of [{...args,item:'@a'},{...args,prohibited:'true'},{...args,command:'permit minecraft:diamond'},
    {...args,path:'/etc/passwd'},{...args,autonomousTrading:true},{...args,direction:'all'}])
    assert.throws(()=>prohibitionArguments(value));
  const getter={...args};Object.defineProperty(getter,'item',{enumerable:true,get(){throw Error('must not evaluate')}});
  assert.throws(()=>prohibitionArguments(getter),/Invalid/);
});
test('confirmed typed policy changes only its owned directional row; selection/adoption/trading remain untouched',async t=>{
  const f=await fixture(t),baseline=policy(f).prohibitions,selected=readFileSync(join(f.root,'state/active.json'));
  const prepared=await f.propose();assert.equal(prepared.record.state,'awaiting_confirmation');
  await assert.rejects(f.engine.execute(prepared.record.id,prepared.authority),/not ready|Trusted Discord event required/);
  const confirmed=await f.confirm(prepared.record),first=await f.engine.execute(confirmed.record.id,confirmed.authority);
  assert.equal(first.state,'verified');assert.deepEqual(owned(f)[0].deny,['accept_as_offering']);
  assert.deepEqual(assessInFreshProcess(f.root),{offering:'prohibited',reward:'valued'});
  assert.deepEqual(policy(f).prohibitions.slice(0,baseline.length),baseline);
  assert.equal(first.result.evidence.observation.minecraftAdoption,'unconfirmed');
  assert.equal(first.result.evidence.observation.tradingModeChanged,false);
  const bytes=readFileSync(policyPath(f));
  assert.equal((await f.engine.execute(confirmed.record.id,confirmed.authority)).duplicate,true);
  assert.deepEqual(readFileSync(policyPath(f)),bytes);
  assert.equal((await f.change({...args,direction:'reward'})).state,'verified');
  assert.deepEqual(owned(f)[0].deny,['accept_as_offering','grant_as_reward']);
  assert.equal((await f.change({...args,prohibited:false})).state,'verified');
  assert.deepEqual(owned(f)[0].deny,['grant_as_reward']);
  assert.equal((await f.change({...args,direction:'both',prohibited:false})).state,'verified');
  assert.deepEqual(owned(f),[]);
  assert.deepEqual(assessInFreshProcess(f.root),{offering:'valued',reward:'valued'});
  assert.deepEqual(policy(f).prohibitions,baseline);assert.deepEqual(readFileSync(join(f.root,'state/active.json')),selected);
});
test('prohibition owner is default-off and refuses unknown items, stale source, and revoked posting permission',async t=>{
  const off=await fixture(t,{enabled:false}),draft=await off.propose(),confirmation=await off.confirm(draft.record);
  assert.equal((await off.engine.execute(confirmation.record.id,confirmation.authority)).state,'failed');
  const f=await fixture(t);
  await assert.rejects(f.propose({...args,item:'minecraft:not_in_snapshot'}),/preconditions unavailable/);
  const p=await f.propose(),c=await f.confirm(p.record),original=readFileSync(policyPath(f));
  writeFileSync(join(f.root,'config/valuation/owner-rules.json'),readFileSync(join(f.root,'config/valuation/owner-rules.json')));
  assert.equal((await f.engine.execute(c.record.id,c.authority)).state,'failed');
  assert.deepEqual(readFileSync(policyPath(f)),original);
  const p2=await f.propose(),c2=await f.confirm(p2.record);f.revoke();
  await assert.rejects(f.engine.execute(c2.record.id,c2.authority),/authority unavailable/);
  assert.deepEqual(readFileSync(policyPath(f)),original);
});
test('shared owner lock excludes legacy/config writers and old read-modify-write cannot overwrite a typed policy',async t=>{
  const f=await fixture(t),roots=await prepareRuntimeRoot(f.root),old=await loadOperatorConfig(roots);
  const prepared=await f.owner.prepare(args);
  await assert.rejects(replaceExchangePolicy(roots,old.exchangePolicyFile,old.exchangePolicy),/EEXIST/);
  prepared.close();
  assert.equal((await f.change()).state,'verified');
  await assert.rejects(replaceExchangePolicy(roots,old.exchangePolicyFile,old.exchangePolicy,{expectedPolicy:old.exchangePolicy}),/changed/);
  const lock=configurationWriter(roots);
  assert.throws(()=>configurationWriter(roots),/EEXIST/);lock.release();
});
test('clearing a typed prohibition never removes built-in or legacy restrictions and no-op has no policy rewrite',async t=>{
  const f=await fixture(t),base=policy(f);
  base.prohibitions.push({id:'discord-foreign-test',targets:{items:['minecraft:diamond']},deny:['grant_as_reward'],reason:'Legacy restriction'});
  writeFileSync(policyPath(f),JSON.stringify(base));
  const before=readFileSync(policyPath(f));
  const result=await f.change({...args,direction:'both',prohibited:false});
  assert.equal(result.state,'verified');assert.equal(result.result.evidence.observation.unchanged,true);
  assert.deepEqual(readFileSync(policyPath(f)),before);
  assert.deepEqual(policy(f).prohibitions,base.prohibitions);
});
test('lost owner acknowledgment preserves source unknown and blocks new policy effects across reopen without replay',async t=>{
  const f=await fixture(t,{loseAck:true}),result=await f.change();
  assert.equal(result.state,'unknown');assert.deepEqual(owned(f)[0].deny,['accept_as_offering']);
  assert.equal(f.owner.lookup(result.id).state,'verified');
  const bytes=readFileSync(policyPath(f));await f.reopen();
  const next=await f.propose({...args,direction:'reward'}),confirmed=await f.confirm(next.record);
  assert.equal((await f.engine.execute(confirmed.record.id,confirmed.authority)).state,'failed');
  assert.deepEqual(readFileSync(policyPath(f)),bytes);
  assert.equal(f.journal.get(result.id).state,'unknown');
});
test('actual killed process after durable effect keeps unknown, saved policy and lane barrier on fresh owner',async t=>{
  const f=await fixture(t);
  const result=spawnSync(process.execPath,['tools/administration/economy-policy-worker-fixture.mjs',realpathSync(f.root)],
    {encoding:'utf8',timeout:20000});
  assert.equal(result.signal,'SIGKILL',result.stderr);
  await f.reopen();
  assert.deepEqual(owned(f)[0].deny,['accept_as_offering']);
  const ledger=join(f.root,'state/administration-policy');
  const record=JSON.parse(readFileSync(join(ledger,readdirSync(ledger)[0])));
  assert.equal(record.state,'verified');assert.equal(f.journal.get(record.operationId).state,'unknown');
  const bytes=readFileSync(policyPath(f));
  await assert.rejects(f.propose({...args,direction:'reward'}),/preconditions unavailable/);
  assert.deepEqual(readFileSync(policyPath(f)),bytes);
});
test('permission is checked again after asynchronous policy preparation, before any final effect',async t=>{
  const options={},f=await fixture(t,options),before=readFileSync(policyPath(f));
  options.afterPrepare=()=>f.revoke();
  const p=await f.propose(),c=await f.confirm(p.record);
  assert.equal((await f.engine.execute(c.record.id,c.authority)).state,'failed');
  assert.deepEqual(readFileSync(policyPath(f)),before);
  assert.deepEqual(readdirSync(join(f.root,'state/administration-policy')),[]);
});
test('prepared owner refuses expired/extended grants without creating effect records',async t=>{
  const f=await fixture(t),prepared=await f.owner.prepare(args),before=readFileSync(policyPath(f));
  try{
    assert.throws(()=>prepared.commit('b'.repeat(64),Date.now()-1),/admission unavailable/);
    assert.throws(()=>prepared.commit('b'.repeat(64),Date.now()+10000),/admission unavailable/);
  }finally{prepared.close()}
  assert.deepEqual(readFileSync(policyPath(f)),before);
  assert.deepEqual(readdirSync(join(f.root,'state/administration-policy')),[]);
});
test('monotonic expiry after owner admission preserves unknown without initiating the rename',async t=>{
  let calls=0;
  const f=await fixture(t,{monotonicNow:()=>++calls<3?0:2000}),before=readFileSync(policyPath(f));
  const result=await f.change();
  assert.equal(result.state,'unknown');assert.equal(f.owner.lookup(result.id).state,'executing');
  assert.deepEqual(readFileSync(policyPath(f)),before);
  const p=await f.propose(),c=await f.confirm(p.record);
  assert.equal((await f.engine.execute(c.record.id,c.authority)).state,'failed');
  assert.deepEqual(readFileSync(policyPath(f)),before);
});
