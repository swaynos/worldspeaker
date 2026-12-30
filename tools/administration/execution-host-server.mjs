// Actual server-host host; disposable file effects ONLY, no Minecraft transport.
import {readFileSync,writeFileSync,realpathSync,mkdirSync} from 'node:fs';
import {join,basename} from 'node:path';
import {X509Certificate} from 'node:crypto';
import {AdministrativeJournal} from '../../companion/src/administration/journal.mjs';
import {AdministrativeExecutor} from '../../companion/src/administration/execution.mjs';
import {createExecutionAdmission} from '../../companion/src/administration/execution-admission.mjs';
import {administrationServer} from './readonly-service.mjs';

const root=realpathSync(process.argv[2]);
if(!basename(root).startsWith('coordinator-'))throw Error('Private execution fixture required');
const config=JSON.parse(readFileSync(join(root,'fixture-config.json'),'utf8'));
if(config.host!=='192.0.2.10'||config.fixtureKind!=='execution')throw Error('Explicit isolated execution fixture required');
const binding={agent:'zeus',account:'default',guild:'1000000000000000001',channel:'2000000000000000001'};
const target={server:'VoiceSurvival',worldId:'00000000-0000-4000-8000-000000000001'};
const baseOrigin={platform:'discord',guild:binding.guild,channel:binding.channel,sender:'323456789012345678'};
mkdirSync(join(root,'effects'),{mode:0o700,recursive:true});
let offset=0,effects=0,captures=0;
const values=new Map(),modes=new Map();
const journal=new AdministrativeJournal(join(root,'operations.sqlite'));
const begin=journal.begin.bind(journal);
journal.begin=(id,...rest)=>{
  const record=begin(id,...rest);
  if(modes.get(id)==='expire')offset+=1001;
  if(modes.get(id)==='rollback')offset-=1001;
  return record;
};
const identity=args=>args.player??args.rule;
const snapshot=args=>({target,state:{identity:identity(args),value:values.get(identity(args))??0}});
const handler={
  capture(args,{assertCurrent}){assertCurrent();captures++;return snapshot(args)},
  apply(args,{commit,operationId,getEffectDeadline}){
    return commit(admit=>admit(snapshot(args),()=>{
      const deadline=getEffectDeadline(),appliedAt=Date.now();
      if(deadline<=appliedAt||deadline>appliedAt+1000)throw Error('Invalid local fixture deadline');
      const entry={operationId,identity:identity(args),before:0,after:1,deadline,appliedAt};
      writeFileSync(join(root,'effects',operationId+'.json'),JSON.stringify(entry),{flag:'wx',mode:0o600});
      effects++;values.set(identity(args),1);return {operationId};
    }));
  },
  verify(args,{receipt}){
    const file=JSON.parse(readFileSync(join(root,'effects',receipt.operationId+'.json'),'utf8'));
    return {verified:file.operationId===receipt.operationId&&file.after===1&&values.get(identity(args))===1,
      target,observation:{fileValue:file.after,liveValue:values.get(identity(args)),deadline:file.deadline}};
  }
};
const executor=new AdministrativeExecutor({journal,target,handlers:{'player.teleport':handler,'world.gamerule.set':handler},
  mutationsEnabled:true});
const cases=['valid','expire','rollback','lateGrant','revoked','confirmed'],plans=[];
for(const [slot,mode] of cases.entries()){
  const origin={...baseOrigin,message:String(423456789012389000n+BigInt(slot*10))};
  const local={origin,assertCurrent(){},async authorize(){}};
  const existing=journal.find(origin,0);
  let record=existing??await executor.propose({origin,slot:0,
    operation:mode==='confirmed'?'world.gamerule.set':'player.teleport',
    parameters:mode==='confirmed'?{rule:'minecraft:keep_inventory',value:true}:
      {player:['ValidFixture','ExpiryFixture','RollbackFixture','LateFixture','RevokedFixture'][slot],
        dimension:'minecraft:overworld',position:{x:8,y:70,z:8}}},local);
  if(!existing&&mode==='confirmed'){
    const confirming={...local,origin:{...origin,message:String(BigInt(origin.message)+1n)}};
    record=await executor.confirm(record.id,'yes',confirming);
  }
  modes.set(record.id,mode);plans.push({mode,record});
}
const admission=createExecutionAdmission({executor,journal,binding,enabled:true,now:()=>Date.now()+offset});
const load=name=>readFileSync(join(root,name));
const server=administrationServer({ca:load('ca.pem'),cert:load('server.pem'),key:load('server.key'),
  clientFingerprint:new X509Certificate(load('client-public.pem')).fingerprint256},
  async()=>{throw Error('No production observations')},{execution:(...args)=>{offset=0;return admission(...args)}});
server.listen(config.port??0,config.host,()=>{
  writeFileSync(join(root,'ready.json'),JSON.stringify({port:server.address().port,host:config.host,plans,
    productionMutationsEnabled:false,fileFixtureOnly:true}),{mode:0o600});
});
let closing=false;
process.on('SIGTERM',async()=>{
  if(closing)return;closing=true;server.closeAllConnections();
  await new Promise(resolve=>server.close(resolve));
  writeFileSync(join(root,'server-result-'+process.pid+'.json'),JSON.stringify({captures,effects,
    productionMutationsEnabled:false,fileFixtureOnly:true}),{mode:0o600});
  journal.close();
});
