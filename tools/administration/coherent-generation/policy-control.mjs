import {readFileSync,writeFileSync} from 'node:fs';
import {loadStartupConfig} from '../../../companion/src/startup-config.ts';
import {createStartupPolicyOwner,startupPolicyOperations} from '../../../companion/src/administration/startup-policy-owner.mjs';
import {createStartupPolicyHandlers} from '../../../companion/src/administration/startup-policy-handler.mjs';
import {AdministrativeExecutor} from '../../../companion/src/administration/execution.mjs';
import {AdministrativeJournal} from '../../../companion/src/administration/journal.mjs';
if(process.env.WS_COHERENT_FIXTURE!=='1')throw Error('Private coherent fixture required');
process.umask(0o077);
const bundle=JSON.parse(readFileSync('/data/config/startup.json','utf8'));
const journal=new AdministrativeJournal('/authority/journal.sqlite');
try{
  const target={server:'VoiceSurvival',worldId:bundle.binding.worldId};
  const owner=await createStartupPolicyOwner({target,binding:bundle.binding,
    bootstrapFile:'/data/config/worldspeaker.properties',bundleFile:'/data/config/startup.json',
    credentialFile:'/data/config/credential.txt',stateDirectory:'/authority/owner',
    sentinels:['/app/config/openclaw.json','/app/config/model-sentinel.json'],loadStartupConfig,enabled:true,
    journalState:id=>journal.get(id).state,
    assertSourceQuiescent:()=>startupPolicyOperations.forEach(op=>journal.assertOperationLaneAvailable(op))});
  const engine=new AdministrativeExecutor({journal,target,mutationsEnabled:true,handlers:createStartupPolicyHandlers({owner})});
  const mode=process.argv[2];
  const operation=mode==='listed_B'?'worldspeaker.conversation.set':mode==='rollback'?'worldspeaker.policy.rollback':null;
  if(!operation)throw Error('Unsupported fixture policy action');
  const parameters=mode==='listed_B'?{mode:'listed',players:['00000000-0000-4000-8000-000000000002']}:
    {backup:JSON.parse(readFileSync('/authority/first-policy-result.json','utf8')).result.evidence.observation.backup};
  const actor=message=>({origin:{platform:'discord',guild:'1000000000000000001',channel:'2000000000000000001',
    sender:'323456789012345678',message},assertCurrent(){},async authorize(){}});
  const a=actor(mode==='listed_B'?'423456789012919001':'423456789012919003');
  const c=actor(mode==='listed_B'?'423456789012919002':'423456789012919004');
  const proposed=await engine.propose({origin:a.origin,slot:0,operation,parameters},a);
  await engine.confirm(proposed.id,'yes',c);
  const result=await engine.execute(proposed.id,c);
  if(result.state!=='verified')throw Error('Fixture policy outcome not verified; no automatic retry');
  writeFileSync('/authority/'+(mode==='listed_B'?'first-policy-result.json':'rollback-policy-result.json'),
    JSON.stringify(result)+'\n',{mode:0o600});
  console.log(JSON.stringify({state:result.state,bundleDigest:result.result.evidence.observation.bundleDigest,
    adoption:result.result.evidence.observation.minecraftAdoption,genuineDiscord:false}));
}finally{journal.close()}
