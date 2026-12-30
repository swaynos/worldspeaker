// Retained private operator qualification. No production endpoint or credentials.
import assert from 'node:assert/strict';
import {execFileSync,spawnSync} from 'node:child_process';
import {mkdtempSync,readFileSync,writeFileSync,readdirSync,realpathSync} from 'node:fs';
import {join,basename} from 'node:path';
import {tmpdir} from 'node:os';
import {createHash} from 'node:crypto';
import {createTypedPolicyOwner} from '../../economy/src/typed-policy.mjs';
import {createEconomyPolicyHandlers} from '../../companion/src/administration/economy-policy-handler.mjs';
import {AdministrativeJournal} from '../../companion/src/administration/journal.mjs';
import {AdministrativeExecutor} from '../../companion/src/administration/execution.mjs';

process.umask(0o077);
const parent=realpathSync(mkdtempSync(join(tmpdir(),'administration-economy-qualification-')));
const root=join(parent,'workspace');
assert.ok(basename(parent).startsWith('administration-economy-'));
execFileSync(process.execPath,['economy/test/prepare-player-runtime.mjs',root],{stdio:'pipe'});
const target={server:'VoiceSurvival',worldId:'00000000-0000-4000-8000-000000000003'},operation='economy.prohibition.set';
const policyPath=join(root,'config/exchange/policy.json'),activePath=join(root,'state/active.json');
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const baseline=JSON.parse(readFileSync(policyPath)),active=sha(readFileSync(activePath));
let journal=new AdministrativeJournal(join(root,'operations.sqlite'));
const options={root,target,enabled:true,journalState:id=>journal.get(id).state,
  assertSourceQuiescent:()=>journal.assertOperationLaneAvailable(operation)};
let owner=await createTypedPolicyOwner(options);
let engine=new AdministrativeExecutor({journal,target,mutationsEnabled:true,handlers:createEconomyPolicyHandlers({owner})});
let event=423456789012699000n;
const actor=message=>({origin:{platform:'discord',guild:'1000000000000000001',channel:'2000000000000000001',
  sender:'323456789012345678',message:message??String(++event)},assertCurrent(){},async authorize(){}});
function independentAssessment(){
  const code=`import {assessWorkspace} from './economy/src/operator.mjs';
    const stack=[{id:'minecraft:diamond',count:'1'}];
    const v=await assessWorkspace(process.argv[1],{offering:stack,reward:stack},{requireActive:true});
    console.log(JSON.stringify({offering:v.offering.outcome,reward:v.reward.outcome}));`;
  return JSON.parse(execFileSync(process.execPath,['--input-type=module','-e',code,root],{encoding:'utf8',stdio:['ignore','pipe','pipe']}));
}
const observations=[];
try{
  for(const [direction,prohibited,expected] of [
    ['offering',true,{offering:'prohibited',reward:'valued'}],
    ['reward',true,{offering:'prohibited',reward:'prohibited'}],
    ['offering',false,{offering:'valued',reward:'prohibited'}],
    ['both',false,{offering:'valued',reward:'valued'}]]){
    const source=actor(),proposed=await engine.propose({origin:source.origin,slot:0,operation,
      parameters:{item:'minecraft:diamond',direction,prohibited}},source);
    assert.equal(proposed.state,'awaiting_confirmation');
    const confirmation=actor();await engine.confirm(proposed.id,'yes',confirmation);
    const result=await engine.execute(proposed.id,confirmation);assert.equal(result.state,'verified');
    const assessed=independentAssessment();assert.deepEqual(assessed,expected);
    const before=sha(readFileSync(policyPath));
    assert.equal((await engine.execute(proposed.id,confirmation)).duplicate,true);
    assert.equal(sha(readFileSync(policyPath)),before);
    assert.equal(sha(readFileSync(activePath)),active);
    observations.push({direction,prohibited,state:result.state,independentOperatorAssessment:assessed,
      duplicateAdditionalEffects:0,minecraftAdoption:result.result.evidence.observation.minecraftAdoption});
  }
  assert.deepEqual(JSON.parse(readFileSync(policyPath)),baseline);
  journal.close();
  const child=spawnSync(process.execPath,['tools/administration/economy-policy-worker-fixture.mjs',root],
    {encoding:'utf8',timeout:20000});
  assert.equal(child.signal,'SIGKILL',child.stderr);
  journal=new AdministrativeJournal(join(root,'operations.sqlite'));journal.recoverInterrupted();
  owner=await createTypedPolicyOwner(options);
  engine=new AdministrativeExecutor({journal,target,mutationsEnabled:true,handlers:createEconomyPolicyHandlers({owner})});
  const rows=readdirSync(join(root,'state/administration-policy')).map(name=>
    JSON.parse(readFileSync(join(root,'state/administration-policy',name))));
  const uncertain=rows.find(row=>journal.get(row.operationId).state==='unknown');
  assert.ok(uncertain);assert.equal(uncertain.state,'verified');
  const effect=sha(readFileSync(policyPath));
  assert.deepEqual(independentAssessment(),{offering:'prohibited',reward:'valued'});
  const duplicate=await engine.execute(uncertain.operationId,actor('423456789012599002'));
  assert.equal(duplicate.duplicate,true);assert.equal(duplicate.state,'unknown');
  await assert.rejects(owner.prepare({item:'minecraft:diamond',direction:'reward',prohibited:true}));
  assert.equal(sha(readFileSync(policyPath)),effect);assert.equal(sha(readFileSync(activePath)),active);
  const report={method:'typed owner file transactions, real source journal, fresh-process operator assessments and actual child SIGKILL',
    fixturePath:parent,node:process.version,genuineDiscord:false,productionMutationsEnabled:false,
    productionFilesReadOrWritten:false,autonomousTradingAuthorityGranted:false,observations,
    recovery:{sourceState:'unknown',ownerState:'verified',duplicateState:duplicate.state,
      duplicateAdditionalEffects:0,staleWriterLockNotStolen:true,newPolicyEffectsBlocked:true,
      independentOperatorAssessment:independentAssessment()},
    activeSelectionSHA256Unchanged:active,policySHA256:effect,finishedAt:new Date().toISOString(),
    limits:'operator-file policy only; not native Minecraft adoption, complete economy administration or conversation/access policy'};
  writeFileSync(join(parent,'evidence.json'),JSON.stringify(report,null,2)+'\n',{mode:0o600});
  console.log(JSON.stringify(report,null,2));
}finally{journal.close()}
