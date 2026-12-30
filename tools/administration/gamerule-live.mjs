// Actual isolated Minecraft gamerules; synthetic Discord authority, no players.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFileSync,statSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {randomBytes} from 'node:crypto';
import {inflateRawSync} from 'node:zlib';
import {setTimeout} from 'node:timers/promises';
import {AdministrativeExecutor} from '../../companion/src/administration/execution.mjs';
import {AdministrativeJournal} from '../../companion/src/administration/journal.mjs';
import {createGameruleHandlers} from '../../companion/src/administration/gamerule-handler.mjs';
import {dockerWorldMutationTransport} from '../../companion/src/administration/whitelist-handler.mjs';

const root=process.env.WS_WHITELIST_FIXTURE,container=process.env.WS_WHITELIST_CONTAINER;
if(!root||!/^WorldspeakerWhitelistFixture-[0-9a-f]{12}$/.test(container??''))throw Error('Disposable fixture required');
const target={server:'VoiceSurvival',worldId:process.env.WS_WHITELIST_WORLD};
const actor={platform:'discord',guild:'1000000000000000001',channel:'2000000000000000001',
  sender:'323456789012345678',message:'423456789012345790'};
const authority={origin:actor,assertCurrent(){},async authorize(){}};
const rcon=command=>execFileSync('docker',['exec',container,'rcon-cli',command],{encoding:'utf8',timeout:5000}).trim();
let dispatches=0,loseNext=false,raceNext=false,last,confirmationEvent=423456789012345800n;
const trace=[];
const transport=dockerWorldMutationTransport(container,(program,args,options)=>{
  if(args[3].startsWith('wsworld apply ')){
    dispatches++;
    const token=args[3].split(' ')[2];
    last=JSON.parse((token.startsWith('z_')?inflateRawSync(Buffer.from(token.slice(2),'base64url'),
      {maxOutputLength:4096}):Buffer.from(token,'base64url')).toString());
    if(raceNext){
      raceNext=false;
      rcon('gamerule minecraft:keep_inventory false');
      rcon('gamerule minecraft:keep_inventory true');
    }
    const result=execFileSync(program,args,options);
    const match=/WSADMIN1:([A-Za-z0-9_-]+)/.exec(result);
    if(match)trace.push(JSON.parse(Buffer.from(match[1],'base64url').toString()));
    if(loseNext){loseNext=false;throw Error('Deliberately lost gamerule acknowledgement')}
    return result;
  }
  return execFileSync(program,args,options);
});
const direct=dockerWorldMutationTransport(container);
const handlers=createGameruleHandlers({target,transport});
const journal=new AdministrativeJournal(join(root,'gamerule-operations.sqlite'));
const engine=new AdministrativeExecutor({journal,target,handlers,mutationsEnabled:true,timeoutMillis:60000});
const propose=(rule,value,slot)=>engine.propose({origin:actor,slot,operation:'world.gamerule.set',
  parameters:{rule,value}},authority);
const confirm=async plan=>{
  const confirming={...authority,origin:{...actor,message:String(++confirmationEvent)}};
  await engine.confirm(plan.id,'yes',confirming);
  return confirming;
};
const evidence=[];
try{
  let plan=await propose('minecraft:keep_inventory',true,0);
  assert.equal(plan.state,'awaiting_confirmation');
  await assert.rejects(engine.execute(plan.id,authority),/Trusted Discord event required/);
  assert.equal(dispatches,0);
  const wrong={...authority,origin:{...actor,sender:'323456789012345679',message:String(++confirmationEvent)}};
  await assert.rejects(engine.confirm(plan.id,'yes',wrong));
  assert.equal(dispatches,0);
  let confirming=await confirm(plan);
  let result=await engine.execute(plan.id,confirming);
  assert.equal(result.state,'verified');
  assert.equal(result.result.evidence.observation.savedValue,true);
  assert.match(rcon('gamerule minecraft:keep_inventory'),/\btrue\b/);
  evidence.push({case:'boolean gamerule, explicit same-user confirmation',state:result.state,
    observation:result.result.evidence.observation,vanilla:rcon('gamerule minecraft:keep_inventory')});
  const count=dispatches;
  assert.equal((await engine.execute(plan.id,confirming)).duplicate,true);assert.equal(dispatches,count);
  evidence.push({case:'duplicate confirmed execution',additionalDispatches:0});

  plan=await propose('minecraft:random_tick_speed',0,1);
  confirming=await confirm(plan);result=await engine.execute(plan.id,confirming);
  assert.equal(result.state,'verified');
  assert.equal(result.result.evidence.observation.value,0);
  assert.equal(result.result.evidence.observation.savedValue,0);
  evidence.push({case:'native integer gamerule including zero',observation:result.result.evidence.observation,
    vanilla:rcon('gamerule minecraft:random_tick_speed')});

  for(const [rule,value] of [['minecraft:missing_rule',true],['minecraft:keep_inventory',1],
    ['minecraft:random_tick_speed',false],['minecraft:random_tick_speed',-1]]){
    await assert.rejects(propose(rule,value,2),/unavailable/);
  }
  evidence.push({case:'unknown rule, wrong registered types and native negative bound',rejected:true});

  plan=await propose('minecraft:keep_inventory',false,3);
  confirming=await confirm(plan);
  rcon('gamerule minecraft:keep_inventory false');
  const staleCount=dispatches;
  assert.equal((await engine.execute(plan.id,confirming)).state,'failed');assert.equal(dispatches,staleCount);
  evidence.push({case:'vanilla write after confirmation',additionalDispatches:0});
  rcon('gamerule minecraft:keep_inventory true');rcon('save-all flush');
  plan=await propose('minecraft:keep_inventory',false,4);
  confirming=await confirm(plan);raceNext=true;
  assert.equal((await engine.execute(plan.id,confirming)).state,'unknown');
  assert.match(rcon('gamerule minecraft:keep_inventory'),/\btrue\b/);
  assert.throws(()=>statSync(join(root,'state',plan.id+'.json')),/ENOENT/);
  evidence.push({case:'ABA vanilla writes during transport rejected by server revision',serverLedgerCreated:false,
    vanilla:rcon('gamerule minecraft:keep_inventory')});

  plan=await propose('minecraft:keep_inventory',false,5);confirming=await confirm(plan);
  await engine.cancel(plan.id,confirming);
  assert.equal((await engine.execute(plan.id,confirming)).state,'cancelled');
  evidence.push({case:'cancelled confirmed gamerule',state:'cancelled'});

  plan=await propose('minecraft:random_tick_speed',2,6);confirming=await confirm(plan);
  loseNext=true;
  assert.equal((await engine.execute(plan.id,confirming)).state,'unknown');
  const payload=structuredClone(last),ledgerPath=join(root,'state',plan.id+'.json');
  const ledger=readFileSync(ledgerPath,'utf8');assert.equal(JSON.parse(ledger).state,'verified');
  const lostCount=dispatches;
  assert.equal((await engine.execute(plan.id,confirming)).duplicate,true);assert.equal(dispatches,lostCount);
  assert.equal(direct('apply',{...payload,nonce:randomBytes(16).toString('hex')}).status,'recorded');
  assert.equal(readFileSync(ledgerPath,'utf8'),ledger);
  evidence.push({case:'lost acknowledgement',journalState:'unknown',serverLedger:'verified',retry:'recorded'});
  execFileSync('docker',['restart','--time','120',container],{stdio:'pipe',timeout:150000});
  let observed;
  const deadline=Date.now()+90000;
  while(Date.now()<deadline){
    try{
      const response=direct('inspect',{version:1,nonce:randomBytes(16).toString('hex'),target,
        operation:'world.gamerule.set',arguments:{rule:'minecraft:random_tick_speed',value:2}});
      if(response.status==='observed'){observed=response.snapshot.state;break}
    }catch{}
    await setTimeout(250);
  }
  assert.equal(observed?.value,2);assert.equal(observed?.savedValue,2);
  assert.match(rcon('gamerule minecraft:keep_inventory'),/\btrue\b/);
  assert.equal(direct('apply',{...payload,nonce:randomBytes(16).toString('hex')}).status,'recorded');
  evidence.push({case:'restart persistence and durable duplicate suppression',observation:observed,
    vanilla:rcon('gamerule minecraft:random_tick_speed')});
  console.log(JSON.stringify({method:'isolated real Minecraft gamerules; synthetic Discord authority',
    productionMutationsEnabled:false,evidence},null,2));
}finally{writeFileSync(join(root,'gamerule-trace.json'),JSON.stringify(trace,null,2));journal.close()}
