// Duplex loopback mutual TLS + actual isolated Minecraft; synthetic Discord.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFileSync,writeFileSync,chmodSync,statSync} from 'node:fs';
import {join} from 'node:path';
import {X509Certificate} from 'node:crypto';
import {AdministrativeJournal} from '../../companion/src/administration/journal.mjs';
import {AdministrativeExecutor} from '../../companion/src/administration/execution.mjs';
import {createExecutionAdmission,bindExecutionApprover} from '../../companion/src/administration/execution-admission.mjs';
import {invokeExecutionAdmission} from '../../companion/src/administration/client.mjs';
import {administrationServer} from './readonly-service.mjs';
import {createTeleportHandlers} from '../../companion/src/administration/teleport-handler.mjs';
import {createGameruleHandlers} from '../../companion/src/administration/gamerule-handler.mjs';
import {dockerPlayerMutationTransport,dockerWorldMutationTransport} from '../../companion/src/administration/whitelist-handler.mjs';

const root=process.env.WS_WHITELIST_FIXTURE,container=process.env.WS_WHITELIST_CONTAINER;
if(!root||!/^WorldspeakerPlayerFixture-[0-9a-f]{12}$/.test(container??''))throw Error('Disposable admission fixture required');
const target={server:'VoiceSurvival',worldId:process.env.WS_WHITELIST_WORLD};
const binding={agent:'zeus',account:'default',guild:'1000000000000000001',channel:'2000000000000000001'};
const origin={platform:'discord',guild:binding.guild,channel:binding.channel,
  sender:'323456789012345678',message:'423456789012347000'};
const local={origin,assertCurrent(){},async authorize(){}};
const ssl=(...args)=>execFileSync('openssl',args,{cwd:root,stdio:'pipe'});
writeFileSync(join(root,'tls.conf'),'[req]\ndistinguished_name=dn\n[dn]\n[ca]\nbasicConstraints=critical,CA:TRUE\n[leaf]\nsubjectAltName=IP:127.0.0.1\nbasicConstraints=CA:FALSE\n');
ssl('req','-new','-x509','-newkey','rsa:2048','-nodes','-days','1','-subj','/CN=AdmissionFixtureCA',
  '-config','tls.conf','-extensions','ca','-out','ca.pem','-keyout','ca.key');
for(const who of ['server','client']){
  ssl('req','-new','-newkey','rsa:2048','-nodes','-subj',`/CN=${who}`,'-out',who+'.csr','-keyout',who+'.key');
  ssl('x509','-req','-in',who+'.csr','-CA','ca.pem','-CAkey','ca.key','-set_serial',who==='server'?'1':'2',
    '-days','1','-extfile','tls.conf','-extensions','leaf','-out',who+'.pem');
}
for(const name of ['ca.pem','client.pem','client.key'])chmodSync(join(root,name),0o600);
let permissionReads=0,dispatches=0,expireNext=false,lastResponse;
const originalFetch=globalThis.fetch;
globalThis.fetch=async url=>{
  permissionReads++;
  if(url.endsWith('/channels/'+binding.channel))return Response.json({id:binding.channel,type:0,guild_id:binding.guild,permission_overwrites:[]});
  if(url.endsWith('/guilds/'+binding.guild))return Response.json({id:binding.guild,roles:[{id:binding.guild,permissions:'3072'}]});
  return Response.json({user:{id:origin.sender},roles:[]});
};
const player=dockerPlayerMutationTransport(container),world=dockerWorldMutationTransport(container);
const guarded=transport=>(action,request)=>{
  if(action==='apply'){
    dispatches++;
    if(expireNext){expireNext=false;request={...request,admissionDeadline:Date.now()-1}}
  }
  const response=transport(action,request);if(action==='apply')lastResponse=response;return response;
};
const journal=new AdministrativeJournal(join(root,'distributed-operations.sqlite'));
const executor=new AdministrativeExecutor({journal,target,handlers:{
  ...createTeleportHandlers({target,dataDirectory:join(root,'data'),transport:guarded(player)}),
  ...createGameruleHandlers({target,transport:guarded(world)})
},mutationsEnabled:true,timeoutMillis:10000});
const server=administrationServer({ca:readFileSync(join(root,'ca.pem')),cert:readFileSync(join(root,'server.pem')),
  key:readFileSync(join(root,'server.key')),clientFingerprint:new X509Certificate(readFileSync(join(root,'client.pem'))).fingerprint256},
  undefined,{execution:createExecutionAdmission({executor,journal,binding,enabled:true})});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const config={endpoint:`https://127.0.0.1:${server.address().port}/v1/administration`,identity:root};
function approve(record,eventOrigin=origin){
  const context={agentId:'zeus',agentAccountId:'default',messageChannel:'discord',nativeChannelId:binding.channel,
    requesterSenderId:origin.sender,runId:'fixture-admission-run',sessionId:'fixture-admission-session',assertInvocationCurrent(){}};
  const nativeEvent={origin:eventOrigin,sessionId:context.sessionId,runId:context.runId,assertCurrent(){},
    ...record.confirmationEvent?{confirmationFor:record.id}:{}};
  return bindExecutionApprover({context,binding,nativeEvent,getDiscord:()=>({token:'fixture-only'}),record});
}
const run=approver=>invokeExecutionAdmission(config,{approver});
const inspect=()=>JSON.parse(execFileSync('docker',['exec',container,'rcon-cli','wsplayerfixture inspect'],
  {encoding:'utf8',timeout:5000}).trim().replace(/^WSFIXTURE:/,''));
const evidence=[];
try{
  const plan=await executor.propose({origin,slot:0,operation:'player.teleport',
    parameters:{player:'AdminFixture',dimension:'minecraft:overworld',position:{x:8,y:70,z:8}}},local);
  const approved=approve(plan),result=await run(approved);
  assert.equal(result.state,'verified');assert.equal(inspect().x,8);
  assert.equal(result.result.evidence.observation.saved.x,8);
  evidence.push({case:'duplex fresh authorization to real teleport',state:result.state,
    permissionReads,liveX:inspect().x,savedX:result.result.evidence.observation.saved.x});
  const before=dispatches;
  assert.equal((await run(approved)).duplicate,true);assert.equal(dispatches,before);
  evidence.push({case:'terminal duplex retry',additionalDispatches:0});
  const expired=await executor.propose({origin,slot:1,operation:'player.teleport',
    parameters:{player:'AdminFixture',dimension:'minecraft:overworld',position:{x:10,y:70,z:10}}},local);
  expireNext=true;
  assert.equal((await run(approve(expired))).state,'unknown');
  assert.equal(lastResponse.status,'rejected');assert.equal(inspect().x,8);
  assert.throws(()=>statSync(join(root,'state',expired.id+'.json')),/ENOENT/);
  const expiredCount=dispatches;
  assert.equal((await run(approve(expired))).state,'unknown');assert.equal(dispatches,expiredCount);
  evidence.push({case:'expired final Minecraft admission',nodeState:'unknown',serverStatus:'rejected',
    ledgerCreated:false,playerX:8,duplicateAdditionalDispatches:0});
  const rule=await executor.propose({origin,slot:2,operation:'world.gamerule.set',
    parameters:{rule:'minecraft:keep_inventory',value:true}},local);
  const confirming={...local,origin:{...origin,message:'423456789012347001'}};
  const confirmed=await executor.confirm(rule.id,'yes',confirming);
  const changed=await run(approve(confirmed,confirming.origin));
  assert.equal(changed.state,'verified');assert.equal(changed.result.evidence.observation.savedValue,true);
  evidence.push({case:'exact-confirmation duplex gamerule',state:changed.state,observation:changed.result.evidence.observation});
  console.log(JSON.stringify({method:'real loopback duplex mutual TLS and isolated Minecraft; synthetic native/Discord context',
    authenticatedClient:false,productionMutationsEnabled:false,evidence},null,2));
}finally{
  globalThis.fetch=originalFetch;
  await new Promise(resolve=>server.close(resolve));journal.close();
}
