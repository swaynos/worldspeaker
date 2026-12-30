// Combined cross-host fixture backend. Only a generated network-isolated server.
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,realpathSync,existsSync} from 'node:fs';
import {join,basename} from 'node:path';
import {execFileSync} from 'node:child_process';
import {X509Certificate,randomBytes} from 'node:crypto';
import {AdministrativeJournal} from '../../companion/src/administration/journal.mjs';
import {AdministrativeExecutor} from '../../companion/src/administration/execution.mjs';
import {createExecutionAdmission} from '../../companion/src/administration/execution-admission.mjs';
import {createTeleportHandlers} from '../../companion/src/administration/teleport-handler.mjs';
import {createGameruleHandlers} from '../../companion/src/administration/gamerule-handler.mjs';
import {dockerPlayerMutationTransport,dockerWorldMutationTransport,cachedProfile} from '../../companion/src/administration/whitelist-handler.mjs';
import {administrationServer} from './readonly-service.mjs';

const root=realpathSync(process.argv[2]);
if(!basename(root).startsWith('coordinator-'))throw Error('Private combined execution fixture required');
const config=JSON.parse(readFileSync(join(root,'fixture-config.json'),'utf8'));
const minecraft=JSON.parse(readFileSync(join(root,'minecraft-ready.json'),'utf8')),container=minecraft.container;
if(config.fixtureKind!=='minecraft-execution'||config.host!=='192.0.2.10'||
    minecraft.fixturePath!==root||!/^WorldspeakerPlayerFixture-[0-9a-f]{12}$/.test(container))
  throw Error('Generated isolated Minecraft required');
const binding={agent:'zeus',account:'default',guild:'1000000000000000001',channel:'2000000000000000001'};
const target={server:'VoiceSurvival',worldId:minecraft.worldId},dataDirectory=join(root,'data');
const baseOrigin={platform:'discord',guild:binding.guild,channel:binding.channel,sender:'323456789012345678'};
const player=dockerPlayerMutationTransport(container),world=dockerWorldMutationTransport(container),modes=new Map();
let dispatches=0;
function observePlayer(parameters){
  return player('inspect',{version:1,nonce:randomBytes(16).toString('hex'),target,operation:'player.teleport',
    profile:cachedProfile(dataDirectory,parameters.player),arguments:parameters}).observation;
}
const guarded=transport=>(action,request)=>{
  if(action!=='apply')return transport(action,request);
  dispatches++;
  const mode=modes.get(request.operationId);
  if(mode==='expired')request={...request,admissionDeadline:Date.now()-1};
  const response=transport(action,request);
  if(mode==='expired'){
    assert.equal(response.status,'rejected');
    assert.equal(existsSync(join(root,'state',request.operationId+'.json')),false);
    const observation=observePlayer(request.arguments);
    assert.equal(observation.live.x,12);assert.equal(observation.saved.x,12);
    writeFileSync(join(root,'expired-observation.json'),JSON.stringify({operationId:request.operationId,
      serverStatus:response.status,serverLedgerCreated:false,observation}),{mode:0o600});
  }
  if(mode==='lostAck'){
    const ledger=JSON.parse(readFileSync(join(root,'state',request.operationId+'.json'),'utf8'));
    assert.equal(ledger.state,'verified');
    const observation=observePlayer(request.arguments);
    assert.equal(observation.live.x,14);assert.equal(observation.saved.x,14);
    writeFileSync(join(root,'lost-ack-observation.json'),JSON.stringify({operationId:request.operationId,
      serverLedgerState:ledger.state,observation}),{mode:0o600});
    throw Error('Deliberately lost native acknowledgement after saved effect');
  }
  return response;
};
const journal=new AdministrativeJournal(join(root,'operations.sqlite'));
const executor=new AdministrativeExecutor({journal,target,handlers:{
  ...createTeleportHandlers({target,dataDirectory,transport:guarded(player)}),
  ...createGameruleHandlers({target,transport:guarded(world)})
},mutationsEnabled:true});
const plans=[];
for(const [slot,mode] of ['valid','expired','lostAck','confirmed'].entries()){
  const origin={...baseOrigin,message:String(423456789012399000n+BigInt(slot*10))};
  const local={origin,assertCurrent(){},async authorize(){}},existing=journal.find(origin,0);
  const position={x:mode==='valid'?8:mode==='expired'?10:14,y:70,z:mode==='valid'?8:mode==='expired'?10:14};
  let record=existing??await executor.propose({origin,slot:0,
    operation:mode==='confirmed'?'world.gamerule.set':'player.teleport',
    parameters:mode==='confirmed'?{rule:'minecraft:keep_inventory',value:true}:
      {player:mode==='valid'?'AdminFixture':'OtherFixture',dimension:'minecraft:overworld',position}},local);
  if(!existing&&mode==='confirmed'){
    record=await executor.confirm(record.id,'yes',{...local,origin:{...origin,message:String(BigInt(origin.message)+1n)}});
  }
  modes.set(record.id,mode);plans.push({mode,record});
}
const load=name=>readFileSync(join(root,name));
const server=administrationServer({ca:load('ca.pem'),cert:load('server.pem'),key:load('server.key'),
  clientFingerprint:new X509Certificate(load('client-public.pem')).fingerprint256},
  async()=>{throw Error('No production reads')},
  {execution:createExecutionAdmission({executor,journal,binding,enabled:true})});
server.listen(config.port??0,config.host,()=>{
  writeFileSync(join(root,'ready.json'),JSON.stringify({port:server.address().port,host:config.host,plans,
    productionMutationsEnabled:false,isolatedMinecraft:true}),{mode:0o600});
});
let closing=false;
process.on('SIGTERM',async()=>{
  if(closing)return;closing=true;server.closeAllConnections();
  await new Promise(resolve=>server.close(resolve));
  const text=execFileSync('docker',['exec',container,'rcon-cli','wsplayerfixture inspect'],
    {encoding:'utf8',timeout:5000,stdio:['ignore','pipe','pipe']}).trim();
  const observed=JSON.parse(text.replace(/^WSFIXTURE:/,''));
  const admin=observePlayer(plans[0].record.parameters.arguments);
  const other=observePlayer(plans[2].record.parameters.arguments);
  const gamerule=world('inspect',{version:1,nonce:randomBytes(16).toString('hex'),target,operation:'world.gamerule.set',
    arguments:{rule:'minecraft:keep_inventory',value:true}}).snapshot.state;
  writeFileSync(join(root,'server-result-'+process.pid+'.json'),JSON.stringify({dispatches,observed,admin,other,gamerule,
    productionMutationsEnabled:false}),{mode:0o600});
  journal.close();
});
