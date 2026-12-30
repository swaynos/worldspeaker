// Actual lifecycle/offline-backup/isolated-restore effects; fixture authority only.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFileSync,writeFileSync,mkdirSync,cpSync,readdirSync} from 'node:fs';
import {join} from 'node:path';
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {setTimeout} from 'node:timers/promises';
import {WorldSnapshots} from '../../companion/src/administration/world-snapshots.mjs';
import {createMaintenanceHandlers} from '../../companion/src/administration/maintenance-handlers.mjs';
import {AdministrativeJournal} from '../../companion/src/administration/journal.mjs';
import {AdministrativeExecutor} from '../../companion/src/administration/execution.mjs';

const root=process.env.WS_WHITELIST_FIXTURE,container=process.env.WS_WHITELIST_CONTAINER;
if(!root||!/^WorldspeakerPlayerFixture-[0-9a-f]{12}$/.test(container??''))throw Error('Disposable maintenance fixture required');
const target={server:'VoiceSurvival',worldId:process.env.WS_WHITELIST_WORLD},data=join(root,'data');
const runtime=join(process.env.HOME,'.local/share/worldspeaker/production/runtime');
const exec=(program,args,timeout=150000)=>execFileSync(program,args,
  {encoding:'utf8',timeout,maxBuffer:1048576,stdio:['ignore','pipe','pipe']}).trim();
const rcon=(name,command)=>exec('docker',['exec',name,'rcon-cli',command],5000);
const sha=value=>createHash('sha256').update(value).digest('hex');
const state=join(root,'maintenance-state');mkdirSync(state,{mode:0o700});
const runtimeIdentity=sha(readFileSync(join(root,'whitelist-administration.jar')));
let actions=0,loseAck=false,event=423456789012429000n;
function inspect(){
  const value=JSON.parse(exec('docker',['inspect','--format',
    '{"running":{{.State.Running}},"epoch":{{json .State.StartedAt}},"id":{{json .Id}},"image":{{json .Image}}}',container]));
  let ready=false;
  if(value.running)try{ready=/players online:/.test(rcon(container,'list'))}catch{}
  return {target,running:value.running,ready,epoch:value.epoch,
    configurationRevision:sha(JSON.stringify({container,id:value.id,image:value.image}))};
}
const lifecycle={inspect,act(action,{deadline,assertCurrent}){
  assertCurrent();assert.ok(Date.now()<deadline);assert.ok(['start','stop','restart'].includes(action));
  actions++;exec('docker',action==='start'?['start',container]:[action,'--time','120',container]);
  if(loseAck){loseAck=false;throw Error('Deliberately lost lifecycle acknowledgement')}
}};
const snapshots=new WorldSnapshots({sourceDirectory:data,stateDirectory:state,target,runtimeIdentity,
  assertOffline(){if(inspect().running)throw Error('Offline server required')}});
const handlers=createMaintenanceHandlers({target,snapshots,lifecycle,verifyTimeoutMillis:120000});
let journal=new AdministrativeJournal(join(root,'maintenance-operations.sqlite'));
let engine=new AdministrativeExecutor({journal,target,handlers,mutationsEnabled:true,timeoutMillis:180000});
let checks=0;
const authority=origin=>({origin,assertCurrent(){},async authorize(){checks++}});
function origin(){return {platform:'discord',guild:'1000000000000000001',channel:'2000000000000000001',
  sender:'323456789012345678',message:String(++event)}}
async function change(operation,parameters={}){
  let actor=authority(origin()),record=await engine.propose({origin:actor.origin,slot:0,operation,parameters},actor);
  if(record.state==='awaiting_confirmation'){
    actor=authority(origin());record=await engine.confirm(record.id,'yes',actor);
  }
  const result=await engine.execute(record.id,actor);
  assert.equal(result.state,'verified');return {result,actor};
}
const observe=name=>JSON.parse(rcon(name,'wsplayerfixture inspect').replace(/^WSFIXTURE:/,''));
async function ready(name){
  const deadline=performance.now()+120000;
  while(performance.now()<deadline){
    try{if(/players online:/.test(rcon(name,'list')))return}catch{}
    await setTimeout(100);
  }
  throw Error('Isolated Minecraft readiness deadline exceeded');
}
const restoreName='WorldspeakerRestoreFixture-'+randomBytes(6).toString('hex');
let restoreAttempted=false;
const evidence=[];
try{
  rcon(container,'tp AdminFixture 8.0 70 8.0');
  rcon(container,'give AdminFixture minecraft:diamond 16');
  rcon(container,'gamerule minecraft:keep_inventory true');rcon(container,'save-all flush');
  const initialEpoch=inspect().epoch;
  await change('lifecycle.restart');
  assert.notEqual(inspect().epoch,initialEpoch);
  assert.equal(observe(container).x,8);assert.equal(observe(container).diamonds,16);
  evidence.push({case:'typed restart',ready:true,epochChanged:true,playerX:8,diamonds:16});
  await change('lifecycle.stop');assert.equal(inspect().running,false);
  const sourceBefore=snapshots.source().id;
  const backupResult=await change('backup.create'),backup=backupResult.result.result.evidence.observation.backup;
  await change('backup.verify',{backup});
  const restored=await change('backup.restore_isolated',{backup});
  const restoration=restored.result.result.evidence.observation.restoration;
  assert.equal(snapshots.source().id,sourceBefore);
  assert.equal(snapshots.verifyRestore(restoration,backup).executionAuthority,false);
  evidence.push({case:'offline backup and isolated typed restore',backup,restoration,
    files:snapshots.verify(backup).files,totalBytes:snapshots.verify(backup).totalBytes,
    originalUnchanged:true,executionAuthority:false});
  const started=await change('lifecycle.start');
  assert.equal(observe(container).x,8);assert.equal(observe(container).diamonds,16);
  const beforeDuplicate=actions;
  assert.equal((await engine.execute(started.result.id,started.actor)).duplicate,true);
  assert.equal(actions,beforeDuplicate);
  evidence.push({case:'typed start and duplicate',ready:true,duplicateAdditionalActions:0});

  // Separate boot copy: never run two servers against the same world directory.
  const boot=join(root,'restored-boot');mkdirSync(boot,{mode:0o700});
  cpSync(join(state,'restores',restoration,'data'),boot,{recursive:true});
  for(const entry of ['libraries','versions','.fabric/server']){
    mkdirSync(join(boot,entry,'..'),{recursive:true,mode:0o700});
    exec('cp',['-a','--reflink=auto',join(data,entry),join(boot,entry)]);
  }
  cpSync(join(data,'mods'),join(boot,'mods'),{recursive:true});
  const launcher=readdirSync(data).find(name=>/^fabric-server-.*\.jar$/.test(name));
  assert.ok(launcher);cpSync(join(data,launcher),join(boot,launcher));
  const profiles=JSON.parse(readFileSync(join(boot,'usercache.json'),'utf8'));
  const profile=profiles.find(row=>row.name==='AdminFixture').uuid,other=profiles.find(row=>row.name==='OtherFixture').uuid;
  const password=randomBytes(32).toString('hex'),env=join(root,'restored-rcon.env');
  writeFileSync(env,'RCON_PASSWORD='+password+'\nRCON_PORT=25575\n',{mode:0o600});
  writeFileSync(join(boot,'eula.txt'),'eula=true\n',{mode:0o600});
  writeFileSync(join(boot,'server.properties'),[
    'server-ip=','server-port=25565','online-mode=true','enforce-secure-profile=true',
    'white-list=true','enforce-whitelist=false','enable-rcon=true','rcon.port=25575',
    'rcon.password='+password,'broadcast-rcon-to-ops=false','max-players=2','view-distance=2',
    'simulation-distance=2','level-name=world','spawn-protection=0',''
  ].join('\n'),{mode:0o600});
  const restoredState=join(root,'restored-admin-state');mkdirSync(restoredState,{mode:0o700});
  const image=exec('docker',['inspect','--format','{{.Image}}',container]),restoredWorld=randomUUID();
  restoreAttempted=true;
  exec('docker',['run','-d','--name',restoreName,'--network','none','--pull','never',
    '--hostname','ws-restored-fixture','--add-host','ws-restored-fixture:127.0.0.1',
    '--user',process.getuid()+':'+process.getgid(),'--cpus','2','--memory','2g','--pids-limit','256',
    '--cap-drop','ALL','--security-opt','no-new-privileges','--env-file',env,
    '-v',boot+':/data','-v',restoredState+':/admin-state','-v',join(runtime,'java')+':/opt/ws-java:ro',
    '-w','/data','--entrypoint','/opt/ws-java/bin/java',image,'-Xmx1G',
    '-Dworldspeaker.administration.enabled=false','-Dworldspeaker.administration.world='+restoredWorld,
    '-Dworldspeaker.administration.state=/admin-state','-Dworldspeaker.fixture.players=true',
    '-Dworldspeaker.fixture.player='+profile,'-Dworldspeaker.fixture.other='+other,'-jar',launcher,'nogui']);
  await ready(restoreName);
  const restoredPlayer=observe(restoreName);
  assert.equal(restoredPlayer.x,8);assert.equal(restoredPlayer.diamonds,16);
  assert.match(rcon(restoreName,'gamerule minecraft:keep_inventory'),/\btrue\b/);
  assert.equal(rcon(restoreName,'wswhitelist inspect invalid').includes('WSADMIN1:'),false);
  assert.deepEqual(readdirSync(restoredState),[]);
  assert.notEqual(restoredWorld,target.worldId);
  snapshots.verifyRestore(restoration,backup);
  evidence.push({case:'actual boot from isolated restoration',playerX:restoredPlayer.x,diamonds:restoredPlayer.diamonds,
    keepInventory:true,newWorldIdentity:true,administrationEnabled:false,copiedExecutionRecords:0,
    sameWorldMountedTwice:false});

  // An effect with a lost acknowledgement must not be replayed after reopen.
  let actor=authority(origin()),proposal=await engine.propose({origin:actor.origin,slot:0,operation:'lifecycle.restart',parameters:{}},actor);
  actor=authority(origin());proposal=await engine.confirm(proposal.id,'yes',actor);
  loseAck=true;
  const uncertain=await engine.execute(proposal.id,actor);assert.equal(uncertain.state,'unknown');
  await ready(container);const afterLoss=actions;
  journal.close();journal=new AdministrativeJournal(join(root,'maintenance-operations.sqlite'));
  engine=new AdministrativeExecutor({journal,target,handlers,mutationsEnabled:true,timeoutMillis:180000});
  assert.equal((await engine.execute(proposal.id,actor)).state,'unknown');assert.equal(actions,afterLoss);
  evidence.push({case:'lost lifecycle acknowledgement and journal reopen',state:'unknown',
    independentlyReady:true,replayActions:0});
  console.log(JSON.stringify({method:'actual isolated Minecraft lifecycle, offline world backup and separate restored boot',
    genuineDiscord:false,authenticatedMinecraftClients:false,productionMutationsEnabled:false,
    productionManageWrapperQualified:false,permissionFixtureChecks:checks,evidence},null,2));
}finally{
  journal.close();
  if(restoreAttempted){
    const exists=execFileSync('docker',['ps','-a','--filter','name=^/'+restoreName+'$','--format','{{.Names}}'],
      {encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
    if(exists===restoreName){
      const logs=execFileSync('docker',['logs',restoreName],{encoding:'utf8',stdio:['ignore','pipe','pipe'],maxBuffer:4194304});
      writeFileSync(join(root,'restored-minecraft.log'),logs,{mode:0o600});
      exec('docker',['stop','--time','120',restoreName]);exec('docker',['rm',restoreName]);
    }
  }
}
