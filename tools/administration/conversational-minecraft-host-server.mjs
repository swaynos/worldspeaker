// Complete conversational/receipt/execution fixture; never the production service.
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,realpathSync,existsSync} from 'node:fs';
import {join,basename} from 'node:path';
import {execFileSync} from 'node:child_process';
import {X509Certificate,randomBytes} from 'node:crypto';
import {AdministrativeJournal} from '../../companion/src/administration/journal.mjs';
import {AdministrativeExecutor} from '../../companion/src/administration/execution.mjs';
import {AdministrativeScheduler} from '../../companion/src/administration/scheduling.mjs';
import {ConversationReceipts} from '../../companion/src/administration/conversation-receipts.mjs';
import {createConversationAdmission} from '../../companion/src/administration/conversation-admission.mjs';
import {createExecutionAdmission} from '../../companion/src/administration/execution-admission.mjs';
import {createTeleportHandlers} from '../../companion/src/administration/teleport-handler.mjs';
import {createGameruleHandlers} from '../../companion/src/administration/gamerule-handler.mjs';
import {dockerPlayerMutationTransport,dockerWorldMutationTransport,cachedProfile} from '../../companion/src/administration/whitelist-handler.mjs';
import {administrationServer} from './readonly-service.mjs';

const root=realpathSync(process.argv[2]);
if(!basename(root).startsWith('coordinator-'))throw Error('Private conversational fixture required');
const config=JSON.parse(readFileSync(join(root,'fixture-config.json'),'utf8'));
const minecraft=JSON.parse(readFileSync(join(root,'minecraft-ready.json'),'utf8')),container=minecraft.container;
if(config.fixtureKind!=='conversational-minecraft'||config.host!=='192.0.2.10'||minecraft.fixturePath!==root||
    !/^WorldspeakerPlayerFixture-[0-9a-f]{12}$/.test(container))throw Error('Isolated Minecraft required');
const binding={agent:'zeus',account:'default',guild:'1000000000000000001',channel:'2000000000000000001'};
const target={server:'VoiceSurvival',worldId:minecraft.worldId},dataDirectory=join(root,'data');
const player=dockerPlayerMutationTransport(container),world=dockerWorldMutationTransport(container);
let dispatches=0;
function observePlayer(parameters){
  return player('inspect',{version:1,nonce:randomBytes(16).toString('hex'),target,operation:'player.teleport',
    profile:cachedProfile(dataDirectory,parameters.player),arguments:parameters}).observation;
}
const guarded=transport=>(action,request)=>{
  if(action!=='apply')return transport(action,request);
  dispatches++;
  const expired=request.operation==='player.teleport'&&request.arguments.position.x===10;
  const lost=request.operation==='player.teleport'&&request.arguments.position.x===14;
  if(expired)request={...request,admissionDeadline:Date.now()-1};
  const response=transport(action,request);
  if(expired){
    assert.equal(response.status,'rejected');
    assert.equal(existsSync(join(root,'state',request.operationId+'.json')),false);
    const observation=observePlayer(request.arguments);
    assert.equal(observation.live.x,12);assert.equal(observation.saved.x,12);
    writeFileSync(join(root,'expired-observation.json'),JSON.stringify({operationId:request.operationId,
      serverStatus:response.status,serverLedgerCreated:false,observation}),{mode:0o600});
  }
  if(lost){
    const ledger=JSON.parse(readFileSync(join(root,'state',request.operationId+'.json'),'utf8'));
    assert.equal(ledger.state,'verified');
    const observation=observePlayer(request.arguments);
    assert.equal(observation.live.x,14);assert.equal(observation.saved.x,14);
    writeFileSync(join(root,'lost-ack-observation.json'),JSON.stringify({operationId:request.operationId,
      serverLedgerState:ledger.state,observation}),{mode:0o600});
    throw Error('Deliberately lost acknowledgement after the actual saved effect');
  }
  return response;
};
const journal=new AdministrativeJournal(join(root,'operations.sqlite'));
const handlers={...createTeleportHandlers({target,dataDirectory,transport:guarded(player)}),
  ...createGameruleHandlers({target,transport:guarded(world)})};
const executor=new AdministrativeExecutor({journal,target,handlers,mutationsEnabled:true});
const receipts=new ConversationReceipts({path:join(root,'receipts.sqlite'),binding});
const scheduler=new AdministrativeScheduler({path:join(root,'schedules.sqlite'),binding,target,
  handlers:createGameruleHandlers({target,transport:guarded(world)}),capabilityRevision:'a'.repeat(64),
  getDiscord(){throw Error('No Discord token on server-host')}});
const load=name=>readFileSync(join(root,name));
const server=administrationServer({ca:load('ca.pem'),cert:load('server.pem'),key:load('server.key'),
  clientFingerprint:new X509Certificate(load('client-public.pem')).fingerprint256},
  async()=>{throw Error('No production reads')},{
    conversation:createConversationAdmission({binding,receipts,journal,executor,scheduler,enabled:true}),
    execution:createExecutionAdmission({binding,receipts,journal,executor,enabled:true})
  });
server.listen(config.port??0,config.host,()=>{
  writeFileSync(join(root,'ready.json'),JSON.stringify({port:server.address().port,host:config.host,
    conversationReceiptsRequired:true,productionMutationsEnabled:false}),{mode:0o600});
});
let closing=false;
process.on('SIGTERM',async()=>{
  if(closing)return;closing=true;server.closeAllConnections();
  await new Promise(resolve=>server.close(resolve));
  const text=execFileSync('docker',['exec',container,'rcon-cli','wsplayerfixture inspect'],
    {encoding:'utf8',timeout:5000,stdio:['ignore','pipe','pipe']}).trim();
  const admin=observePlayer({player:'AdminFixture',dimension:'minecraft:overworld',position:{x:8,y:70,z:8}});
  const other=observePlayer({player:'OtherFixture',dimension:'minecraft:overworld',position:{x:14,y:70,z:14}});
  const gamerule=world('inspect',{version:1,nonce:randomBytes(16).toString('hex'),target,operation:'world.gamerule.set',
    arguments:{rule:'minecraft:keep_inventory',value:true}}).snapshot.state;
  writeFileSync(join(root,'server-result-'+process.pid+'.json'),JSON.stringify({dispatches,admin,other,gamerule,
    observed:JSON.parse(text.replace(/^WSFIXTURE:/,'')),conversationReceiptsRequired:true,
    productionMutationsEnabled:false}),{mode:0o600});
  receipts.close();scheduler.close();journal.close();
});
