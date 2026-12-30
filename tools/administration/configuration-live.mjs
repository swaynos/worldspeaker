// Isolated Compose-owned configuration, real Minecraft; synthetic Discord.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {join} from 'node:path';
import {randomBytes} from 'node:crypto';
import {setTimeout} from 'node:timers/promises';
import {AdministrativeJournal} from '../../companion/src/administration/journal.mjs';
import {AdministrativeExecutor} from '../../companion/src/administration/execution.mjs';
import {createConfigurationHandlers} from '../../companion/src/administration/configuration-handler.mjs';
import {createComposeRenderer} from '../../companion/src/administration/compose-renderer.mjs';

const root=process.env.WS_WHITELIST_FIXTURE;
if(!root||!/^\/home\/[^/]+\/\.local\/share\/worldspeaker-tests\/configuration-[a-z0-9_]+$/.test(root))
  throw Error('Disposable configuration fixture required');
const target={server:'VoiceSurvival',worldId:process.env.WS_WHITELIST_WORLD};
const token=randomBytes(6).toString('hex'),project='worldspeaker-config-fixture-'+token,
  container='WorldspeakerConfigurationFixture-'+token;
const runtime=join(process.env.HOME,'.local/share/worldspeaker/production/runtime');
const baseFile=join(root,'compose.base.json'),overlayFile=join(root,'compose.override.json'),state=join(root,'configuration-state');
mkdirSync(state,{mode:0o700});
const image=JSON.parse(execFileSync('docker',['inspect','VoiceSurvival'],{encoding:'utf8'}))[0].Image;
const profiles=JSON.parse(readFileSync(join(root,'data/usercache.json'),'utf8'));
const player=profiles.find(p=>p.name==='AdminFixture').uuid,other=profiles.find(p=>p.name==='OtherFixture').uuid;
const properties=readFileSync(join(root,'data/server.properties'),'utf8');
const password=/^rcon\.password=(.+)$/m.exec(properties)?.[1];
if(!password)throw Error('Fixture RCON identity unavailable');
const launcher=(await import('node:fs')).readdirSync(join(root,'data')).find(n=>/^fabric-server-.*\.jar$/.test(n));
if(!launcher)throw Error('Pinned fixture launcher unavailable');
writeFileSync(join(root,'configuration-start.sh'),[
  '#!/bin/bash','set -euo pipefail',
  'mc-image-helper set-properties --definitions /image/property-definitions.json /data/server.properties',
  `exec /opt/ws-java/bin/java -Xmx1G -Dworldspeaker.administration.enabled=true -Dworldspeaker.administration.world=${target.worldId} -Dworldspeaker.administration.state=/admin-state -Dworldspeaker.fixture.players=true -Dworldspeaker.fixture.player=${player} -Dworldspeaker.fixture.other=${other} -jar ${launcher} nogui`,''
].join('\n'),{mode:0o700});
const service={image,container_name:container,pull_policy:'never',network_mode:'none',
  hostname:'ws-admin-fixture',extra_hosts:['ws-admin-fixture:127.0.0.1'],
  user:`${process.getuid()}:${process.getgid()}`,cpus:2,mem_limit:'2g',pids_limit:256,
  cap_drop:['ALL'],security_opt:['no-new-privileges:true'],working_dir:'/data',
  entrypoint:['/bin/bash','/fixture-start.sh'],
  volumes:[`${root}/data:/data`,`${root}/state:/admin-state`,`${runtime}/java:/opt/ws-java:ro`,
    `${root}/configuration-start.sh:/fixture-start.sh:ro`],
  environment:{TYPE:'FABRIC',VERSION:'26.3',ENABLE_RCON:'true',RCON_PASSWORD:password,RCON_PORT:'25575',
    VIEW_DISTANCE:'2',SIMULATION_DISTANCE:'2',MAX_PLAYERS:'2',MOTD:'Configuration baseline',
    WHITELIST_PROP:'true',ENFORCE_WHITELIST:'false'}};
writeFileSync(baseFile,JSON.stringify({services:{minecraft:service}}),{mode:0o600});
writeFileSync(overlayFile,JSON.stringify({services:{minecraft:{environment:{MAX_PLAYERS:'2',MOTD:'Configuration baseline'}}},
  'x-preserve':{value:'unrelated'}}),{mode:0o600});
const compose=(...args)=>execFileSync('docker',['compose','--project-name',project,'-f',baseFile,'-f',overlayFile,...args],
  {encoding:'utf8',timeout:150000,maxBuffer:1024*1024,stdio:['ignore','pipe','pipe']});
const inspect=()=>{
  const text=execFileSync('docker',['exec',container,'rcon-cli','wsplayerfixture configuration'],
    {encoding:'utf8',timeout:5000,maxBuffer:16384,stdio:['ignore','pipe','pipe']}).trim();
  if(!text.startsWith('WSCONFIG:'))throw Error('Native configuration unavailable');
  const values=JSON.parse(text.slice('WSCONFIG:'.length));
  const epoch=execFileSync('docker',['inspect','--format','{{.State.StartedAt}}',container],
    {encoding:'utf8',timeout:5000,stdio:['ignore','pipe','pipe']}).trim();
  return {epoch,values};
};
async function recreate(){
  compose('up','-d','--force-recreate','--no-build','--pull','never');
  const deadline=Date.now()+90000;
  while(Date.now()<deadline){
    try{return inspect()}catch{}
    await setTimeout(250);
  }
  throw Error('Isolated configuration startup deadline exceeded');
}
const adapter=createConfigurationHandlers({target,overlayFile,stateDirectory:state,
  render:createComposeRenderer({baseFile,stateDirectory:state,projectName:project}),readRuntime:inspect});
const journal=new AdministrativeJournal(join(state,'operations.sqlite'));
const executor=new AdministrativeExecutor({journal,target,handlers:adapter.handlers,mutationsEnabled:true,timeoutMillis:60000});
const origin={platform:'discord',guild:'1000000000000000001',channel:'2000000000000000001',
  sender:'323456789012345678',message:'423456789012348000'};
const authority={origin,assertCurrent(){},async authorize(){}};
let confirmingEvent=423456789012348100n;
async function change(operation,parameters,slot){
  const plan=await executor.propose({origin,slot,operation,parameters},authority);
  const confirming={...authority,origin:{...origin,message:String(++confirmingEvent)}};
  await executor.confirm(plan.id,'yes',confirming);
  const result=await executor.execute(plan.id,confirming);
  assert.equal(result.state,'verified');
  return result;
}
const evidence=[];
try{
  const baseline=await recreate();assert.equal(baseline.values.maxPlayers,2);
  const saved=await change('configuration.set',{setting:'maxPlayers',value:4},0);
  assert.equal(saved.result.evidence.observation.activation,'pending_restart');
  assert.equal(inspect().values.maxPlayers,2);
  const rollbackId=saved.result.evidence.observation.rollbackId;
  evidence.push({case:'saved not active before recreation',maximum:inspect().values.maxPlayers,
    desired:adapter.observe().desired.maxPlayers,activation:adapter.observe().activation});
  const activated=await recreate();
  assert.notEqual(activated.epoch,baseline.epoch);assert.equal(activated.values.maxPlayers,4);
  assert.equal(adapter.observe().activation,'active');
  const persisted=await recreate();assert.equal(persisted.values.maxPlayers,4);
  evidence.push({case:'restart-required activation and subsequent persistence',maximum:persisted.values.maxPlayers,activation:adapter.observe().activation});
  process.env.WS_CONFIG_CANARY='PRIVATE_CANARY_MUST_NOT_APPEAR';
  const literal='Literal ${WS_CONFIG_CANARY}';
  await change('configuration.set',{setting:'motd',value:literal},1);
  await change('configuration.set',{setting:'viewDistance',value:3},2);
  await change('configuration.set',{setting:'simulationDistance',value:3},3);
  const configured=await recreate();
  assert.equal(configured.values.motd,literal);
  assert.equal(configured.values.viewDistance,3);assert.equal(configured.values.simulationDistance,3);
  delete process.env.WS_CONFIG_CANARY;
  evidence.push({case:'literal Compose dollar text and native distance settings',motd:inspect().values.motd,
    viewDistance:configured.values.viewDistance,simulationDistance:configured.values.simulationDistance,canaryExpanded:false});
  const reverted=await change('configuration.rollback',{backup:rollbackId},4);
  assert.equal(reverted.result.evidence.observation.activation,'pending_restart');
  const restored=await recreate();assert.equal(restored.values.maxPlayers,2);
  assert.equal(restored.values.motd,'Configuration baseline');
  assert.equal(restored.values.viewDistance,2);assert.equal(restored.values.simulationDistance,2);
  assert.equal(JSON.parse(readFileSync(overlayFile,'utf8'))['x-preserve'].value,'unrelated');
  evidence.push({case:'typed rollback and restart activation',maximum:restored.values.maxPlayers,motd:restored.values.motd,unrelatedPreserved:true});
  console.log(JSON.stringify({method:'real isolated Compose/property-definitions/Minecraft; synthetic Discord authority',
    productionMutationsEnabled:false,evidence},null,2));
}finally{
  try{writeFileSync(join(root,'configuration-minecraft.log'),compose('logs','--no-color'))}catch{}
  compose('down','--remove-orphans');journal.close();
}
