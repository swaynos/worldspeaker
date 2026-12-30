// Child-only qualification: terminate after the actual owner effect, before its reply.
import {basename,dirname,join} from 'node:path';
import {realpathSync} from 'node:fs';
import {createTypedPolicyOwner} from '../../economy/src/typed-policy.mjs';
import {createEconomyPolicyHandlers} from '../../companion/src/administration/economy-policy-handler.mjs';
import {AdministrativeJournal} from '../../companion/src/administration/journal.mjs';
import {AdministrativeExecutor} from '../../companion/src/administration/execution.mjs';
const root=realpathSync(process.argv[2]);
if(basename(root)!=='workspace'||!basename(dirname(root)).startsWith('administration-economy-'))throw Error('Private fixture required');
const operation='economy.prohibition.set',target={server:'VoiceSurvival',worldId:'00000000-0000-4000-8000-000000000003'};
const journal=new AdministrativeJournal(join(root,'operations.sqlite'));
const owner=await createTypedPolicyOwner({root,target,enabled:true,
  journalState:id=>journal.get(id).state,assertSourceQuiescent:()=>journal.assertOperationLaneAvailable(operation)});
const injected={...owner,async prepare(args){
  const prepared=await owner.prepare(args);return {...prepared,commit(...values){
    prepared.commit(...values);process.kill(process.pid,'SIGKILL');
  }};
}};
const executor=new AdministrativeExecutor({journal,target,mutationsEnabled:true,handlers:createEconomyPolicyHandlers({owner:injected})});
const actor=message=>({origin:{platform:'discord',guild:'1000000000000000001',channel:'2000000000000000001',
  sender:'323456789012345678',message},assertCurrent(){},async authorize(){}});
const source=actor('423456789012599001'),confirmation=actor('423456789012599002');
const proposed=await executor.propose({origin:source.origin,slot:0,operation,
  parameters:{item:'minecraft:diamond',direction:'offering',prohibited:true}},source);
await executor.confirm(proposed.id,'yes',confirmation);
await executor.execute(proposed.id,confirmation);
throw Error('Fault injection did not terminate child');
