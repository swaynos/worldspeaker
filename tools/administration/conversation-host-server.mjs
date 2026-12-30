// Dedicated non-executing cross-host fixture. Never the production service.
import {readFileSync,writeFileSync,realpathSync} from 'node:fs';
import {join,basename} from 'node:path';
import {X509Certificate} from 'node:crypto';
import {AdministrativeJournal} from '../../companion/src/administration/journal.mjs';
import {AdministrativeExecutor} from '../../companion/src/administration/execution.mjs';
import {AdministrativeScheduler} from '../../companion/src/administration/scheduling.mjs';
import {ConversationReceipts} from '../../companion/src/administration/conversation-receipts.mjs';
import {createConversationAdmission} from '../../companion/src/administration/conversation-admission.mjs';
import {administrationServer} from './readonly-service.mjs';

const root=realpathSync(process.argv[2]);
if(!basename(root).startsWith('coordinator-'))throw Error('Private coordinator fixture required');
const config=JSON.parse(readFileSync(join(root,'fixture-config.json'),'utf8'));
if(config.host!=='192.0.2.10')throw Error('Explicit private qualification interface required');
const binding={agent:'zeus',account:'default',guild:'1000000000000000001',channel:'2000000000000000001'};
const target={server:'VoiceSurvival',worldId:'00000000-0000-4000-8000-000000000001'};
let captures=0,effects=0;
const handlers={'world.gamerule.set':{
  capture(_parameters,{assertCurrent}){assertCurrent();captures++;return {target,state:{value:false}}},
  apply(){effects++;throw Error('Cross-host fixture has no Minecraft mutation capability')},
  verify(){throw Error('Cross-host fixture has no effects')}
}};
const journal=new AdministrativeJournal(join(root,'operations.sqlite'));
const executor=new AdministrativeExecutor({journal,target,handlers});
const scheduler=new AdministrativeScheduler({path:join(root,'schedules.sqlite'),binding,target,handlers,
  capabilityRevision:'a'.repeat(64),getDiscord(){throw Error('Discord credentials must stay on source host')}});
const receipts=new ConversationReceipts({path:join(root,'receipts.sqlite'),binding});
const trace=[];
const conversation=createConversationAdmission({binding,journal,executor,scheduler,receipts,enabled:true,
  report:value=>{trace.push(value);writeFileSync(join(root,'server-trace.json'),JSON.stringify(trace),{mode:0o600})}});
const load=name=>readFileSync(join(root,name));
const server=administrationServer({ca:load('ca.pem'),cert:load('server.pem'),key:load('server.key'),
  clientFingerprint:new X509Certificate(load('client-public.pem')).fingerprint256},
  async()=>{throw Error('No production observation in this fixture')},{conversation});
server.listen(config.port??0,config.host,()=>{
  writeFileSync(join(root,'ready.json'),JSON.stringify({port:server.address().port,host:config.host,
    preparationEnabled:true,executionEnabled:false}),{mode:0o600});
});
let closing=false;
async function stop(){
  if(closing)return;closing=true;
  server.closeAllConnections();
  await new Promise(resolve=>server.close(resolve));
  writeFileSync(join(root,'server-result-'+process.pid+'.json'),JSON.stringify({captures,effects,
    executionEnabled:false,workerEnabled:false}),{mode:0o600});
  receipts.close();scheduler.close();journal.close();
}
process.on('SIGTERM',()=>{stop().catch(()=>{process.exitCode=1})});
process.on('SIGINT',()=>{stop().catch(()=>{process.exitCode=1})});
