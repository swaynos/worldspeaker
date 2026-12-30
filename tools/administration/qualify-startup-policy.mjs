import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,readdirSync,realpathSync} from 'node:fs';
import {basename,join} from 'node:path';
import {createHash} from 'node:crypto';
import {execFileSync,spawnSync} from 'node:child_process';
import {startupFixture,playerA,playerB} from './startup-policy-fixture.mjs';
const root=realpathSync(process.argv[2]);
if(!basename(root).startsWith('startup-policy-qualification-'))throw Error('Private startup fixture required');
process.umask(0o077);
const probe=JSON.parse(readFileSync(join(root,'probe.json'),'utf8'));
function native(bootstrap){
  return JSON.parse(execFileSync(probe.java,['-Djava.io.tmpdir='+root,'-cp',probe.classpath,'StartupPolicyProbe',bootstrap],
    {encoding:'utf8',timeout:15000,stdio:['ignore','pipe','pipe']}));
}
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const f=await startupFixture(root);
const protectedFiles=['model.json','personality.txt','policy/credential.txt'];
const before=Object.fromEntries(protectedFiles.map(name=>[name,sha(readFileSync(join(root,name)))]));
const observations=[];
let closed=false;
try{
  const initial=native(f.bootstrapFile);
  assert.equal(initial.allowsA,true);assert.equal(initial.allowsB,false);
  const first=await f.change('worldspeaker.conversation.set',{mode:'listed',players:[playerB]});
  assert.equal(first.state,'verified');
  const listed=native(f.bootstrapFile);
  assert.equal(listed.allowsA,false);assert.equal(listed.allowsB,true);
  observations.push({case:'confirmed listed conversation file activation',state:first.state,native:listed});
  const restricted=await f.change('worldspeaker.access.denial.set',{ability:'worldspeaker.core.observe_player',denied:true});
  assert.equal(restricted.state,'verified');
  const denied=native(f.bootstrapFile);
  assert.equal(denied.abilityRevision,4);assert.ok(denied.deniedAbilities.includes('worldspeaker.core.observe_player'));
  assert.ok(denied.deniedAbilities.includes('worldspeaker.core.strike_lightning'));
  observations.push({case:'owned access denial preserves existing restriction',state:restricted.state,native:denied});
  const universal=await f.change('worldspeaker.conversation.set',{mode:'all_authenticated',players:[]});
  assert.equal(universal.state,'verified');
  const all=native(f.bootstrapFile);assert.equal(all.allowsA,true);assert.equal(all.allowsB,true);
  observations.push({case:'explicit all-authenticated conversation mode',state:universal.state,native:all});
  // Restore only owned policy from before the access denial, not a whole config/journal.
  const restored=await f.change('worldspeaker.policy.rollback',{backup:restricted.result.evidence.observation.backup});
  assert.equal(restored.state,'verified');
  const rolled=native(f.bootstrapFile);
  assert.equal(rolled.allowsA,false);assert.equal(rolled.allowsB,true);
  assert.equal(rolled.abilityRevision,5);assert.deepEqual(rolled.deniedAbilities,['worldspeaker.core.strike_lightning']);
  observations.push({case:'confirmed policy-only rollback advances ability revision',state:restored.state,native:rolled});
  for(const [name,value] of Object.entries(before))assert.equal(sha(readFileSync(join(root,name))),value);
  f.close();closed=true;
  const killed=spawnSync(process.execPath,[join(root,'worker.mjs'),root],{encoding:'utf8',timeout:30000});
  assert.equal(killed.signal,'SIGKILL',killed.stderr);
  await f.reopen();closed=false;
  const records=readdirSync(join(root,'state/records')).map(name=>JSON.parse(readFileSync(join(root,'state/records',name))));
  const uncertain=records.find(row=>f.journal.get(row.operationId).state==='unknown');
  assert.ok(uncertain);assert.equal(uncertain.state,'verified');
  const persisted=native(f.bootstrapFile),bytes=readFileSync(f.bundleFile);
  assert.equal(persisted.allowsA,true);assert.equal(persisted.allowsB,false);
  const duplicate=await f.engine.execute(uncertain.operationId,f.actor('423456789012899002'));
  assert.equal(duplicate.duplicate,true);assert.equal(duplicate.state,'unknown');
  await assert.rejects(f.change('worldspeaker.conversation.set',{mode:'listed',players:[playerB]}));
  assert.deepEqual(readFileSync(f.bundleFile),bytes);
  for(const [name,value] of Object.entries(before))assert.equal(sha(readFileSync(join(root,name))),value);
  const report={method:'typed native startup owner, shared TypeScript loader and independent fresh-JVM native parser',
    fixturePath:root,observations,recovery:{source:'unknown',owner:'verified',duplicateState:duplicate.state,staleLockPreserved:true,
      newPolicyEffectsBlocked:true,additionalEffects:0,native:persisted},
    protectedFilesUnchanged:true,productionMutationsEnabled:false,productionConfigurationOrWorldReadOrWritten:false,
    autonomousTradingAuthorityGranted:false,genuineDiscord:false,runningMinecraftAdoptionQualified:false,
    finishedAt:new Date().toISOString()};
  writeFileSync(join(root,'evidence.json'),JSON.stringify(report,null,2)+'\n',{mode:0o600});
  console.log(JSON.stringify(report,null,2));
}finally{if(!closed)f.close()}
