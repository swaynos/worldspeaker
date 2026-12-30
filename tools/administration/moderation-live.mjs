// Real native lists and ServerPlayer objects; fixture connection, synthetic Discord.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFileSync,statSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {randomBytes} from 'node:crypto';
import {inflateRawSync} from 'node:zlib';
import {setTimeout} from 'node:timers/promises';
import {AdministrativeExecutor} from '../../companion/src/administration/execution.mjs';
import {AdministrativeJournal} from '../../companion/src/administration/journal.mjs';
import {createModerationHandlers} from '../../companion/src/administration/moderation-handler.mjs';
import {dockerModerationTransport} from '../../companion/src/administration/whitelist-handler.mjs';

const root=process.env.WS_WHITELIST_FIXTURE,container=process.env.WS_WHITELIST_CONTAINER;
if(!root||!/^WorldspeakerPlayerFixture-[0-9a-f]{12}$/.test(container??''))throw Error('Disposable moderation fixture required');
const target={server:'VoiceSurvival',worldId:process.env.WS_WHITELIST_WORLD};
const actor={platform:'discord',guild:'1000000000000000001',channel:'2000000000000000001',
  sender:'323456789012345678',message:'423456789012345900'};
const authority={origin:actor,assertCurrent(){},async authorize(){}};
const rcon=command=>execFileSync('docker',['exec',container,'rcon-cli',command],{encoding:'utf8',timeout:5000}).trim();
const observe=()=>JSON.parse(rcon('wsplayerfixture inspect').replace(/^WSFIXTURE:/,''));
const file=name=>JSON.parse(readFileSync(join(root,'data',name),'utf8'));
let dispatches=0,loseNext=false,raceNext=false,last,confirmationEvent=423456789012346000n;
const trace=[];
const transport=dockerModerationTransport(container,(program,args,options)=>{
  if(args[3].startsWith('wsmoderation apply ')){
    dispatches++;
    const token=args[3].split(' ')[2];
    last=JSON.parse((token.startsWith('z_')?inflateRawSync(Buffer.from(token.slice(2),'base64url'),
      {maxOutputLength:4096}):Buffer.from(token,'base64url')).toString());
    if(raceNext){raceNext=false;rcon('op AdminFixture')}
    const result=execFileSync(program,args,options);
    const match=/WSADMIN1:([A-Za-z0-9_-]+)/.exec(result);
    if(match)trace.push(JSON.parse(Buffer.from(match[1],'base64url').toString()));
    if(loseNext){loseNext=false;throw Error('Deliberately lost moderation acknowledgement')}
    return result;
  }
  return execFileSync(program,args,options);
});
const direct=dockerModerationTransport(container);
const journal=new AdministrativeJournal(join(root,'moderation-operations.sqlite'));
const engine=new AdministrativeExecutor({journal,target,
  handlers:createModerationHandlers({target,dataDirectory:join(root,'data'),transport}),
  mutationsEnabled:true,timeoutMillis:60000});
const propose=(operation,parameters,slot)=>engine.propose({origin:actor,slot,operation,parameters},authority);
const confirm=async plan=>{
  const confirming={...authority,origin:{...actor,message:String(++confirmationEvent)}};
  await engine.confirm(plan.id,'yes',confirming);return confirming;
};
const evidence=[];
try{
  let plan=await propose('player.operator.grant',{player:'AdminFixture'},0);
  assert.equal(plan.state,'awaiting_confirmation');
  await assert.rejects(engine.execute(plan.id,authority),/Trusted Discord event required/);
  const wrong={...authority,origin:{...actor,sender:'323456789012345679',message:String(++confirmationEvent)}};
  await assert.rejects(engine.confirm(plan.id,'yes',wrong));assert.equal(dispatches,0);
  let confirming=await confirm(plan),result=await engine.execute(plan.id,confirming);
  assert.equal(result.state,'verified');assert.equal(observe().operator,true);
  assert.equal(file('ops.json').find(x=>x.name==='AdminFixture').level,result.result.evidence.observation.defaultOperatorLevel);
  evidence.push({case:'confirmed operator grant',observation:result.result.evidence.observation});
  const grantedCount=dispatches;
  assert.equal((await engine.execute(plan.id,confirming)).duplicate,true);assert.equal(dispatches,grantedCount);
  plan=await propose('player.operator.revoke',{player:'AdminFixture'},1);
  result=await engine.execute(plan.id,authority);assert.equal(result.state,'verified');
  assert.equal(observe().operator,false);assert.equal(file('ops.json').some(x=>x.name==='AdminFixture'),false);
  evidence.push({case:'operator revoke',live:false,persisted:false});

  plan=await propose('player.operator.grant',{player:'AdminFixture'},2);confirming=await confirm(plan);
  rcon('op AdminFixture');const staleCount=dispatches;
  assert.equal((await engine.execute(plan.id,confirming)).state,'failed');assert.equal(dispatches,staleCount);
  rcon('deop AdminFixture');
  evidence.push({case:'operator state changed after confirmation',additionalDispatches:0});
  plan=await propose('player.operator.grant',{player:'AdminFixture'},3);confirming=await confirm(plan);
  raceNext=true;assert.equal((await engine.execute(plan.id,confirming)).state,'unknown');
  assert.throws(()=>statSync(join(root,'state',plan.id+'.json')),/ENOENT/);
  rcon('deop AdminFixture');
  evidence.push({case:'operator race during transport',serverLedgerCreated:false});

  plan=await propose('player.ban',{player:'AdminFixture',reason:'Cancelled fixture proposal'},4);
  confirming=await confirm(plan);await engine.cancel(plan.id,confirming);
  assert.equal((await engine.execute(plan.id,confirming)).state,'cancelled');
  evidence.push({case:'cancelled confirmed ban',state:'cancelled'});

  plan=await propose('player.kick',{player:'OtherFixture',reason:'Fixture disconnect'},5);
  result=await engine.execute(plan.id,authority);assert.equal(result.state,'verified');
  assert.equal(observe().otherConnected,false);
  assert.equal(JSON.parse(readFileSync(join(root,'state',plan.id+'.json'),'utf8')).state,'submitted');
  const kickPayload=structuredClone(last);
  assert.equal(direct('apply',{...kickPayload,nonce:randomBytes(16).toString('hex')}).status,'submitted');
  evidence.push({case:'native kick with fixture packet completion',connected:false,serverState:'submitted'});
  await assert.rejects(propose('player.kick',{player:'OtherFixture'},6),/Administrative preconditions unavailable/);

  const banReason='Fixture griefing; literal reason, not a command';
  plan=await propose('player.ban',{player:'AdminFixture',reason:banReason},7);
  await assert.rejects(engine.execute(plan.id,authority),/Trusted Discord event required/);
  confirming=await confirm(plan);result=await engine.execute(plan.id,confirming);
  assert.equal(result.state,'verified');assert.equal(observe().connected,false);
  assert.equal(file('banned-players.json').find(x=>x.name==='AdminFixture').reason,banReason);
  assert.match(rcon('banlist players'),/AdminFixture/);
  evidence.push({case:'confirmed permanent ban and native disconnect',observation:result.result.evidence.observation,
    vanilla:rcon('banlist players')});
  plan=await propose('player.unban',{player:'AdminFixture'},8);
  result=await engine.execute(plan.id,authority);assert.equal(result.state,'verified');
  assert.equal(file('banned-players.json').some(x=>x.name==='AdminFixture'),false);
  evidence.push({case:'offline unban',persisted:false,vanilla:rcon('banlist players')});

  plan=await propose('player.operator.grant',{player:'OtherFixture'},9);confirming=await confirm(plan);
  assert.equal((await engine.execute(plan.id,confirming)).state,'verified');
  plan=await propose('player.ban',{player:'AdminFixture',reason:'Persistence fixture'},10);
  confirming=await confirm(plan);loseNext=true;
  assert.equal((await engine.execute(plan.id,confirming)).state,'unknown');
  const payload=structuredClone(last),ledgerPath=join(root,'state',plan.id+'.json');
  const ledger=readFileSync(ledgerPath,'utf8');assert.equal(JSON.parse(ledger).state,'verified');
  const lostCount=dispatches;
  assert.equal((await engine.execute(plan.id,confirming)).duplicate,true);assert.equal(dispatches,lostCount);
  assert.equal(direct('apply',{...payload,nonce:randomBytes(16).toString('hex')}).status,'recorded');
  assert.equal(readFileSync(ledgerPath,'utf8'),ledger);
  evidence.push({case:'lost offline-ban acknowledgement',journalState:'unknown',serverLedger:'verified',retry:'recorded'});
  execFileSync('docker',['restart','--time','120',container],{stdio:'pipe',timeout:150000});
  const deadline=Date.now()+90000;let restored;
  while(Date.now()<deadline){
    try{restored=observe();if(restored.otherOperator)break}catch{}
    await setTimeout(250);
  }
  assert.equal(restored?.otherOperator,true);assert.match(rcon('banlist players'),/AdminFixture/);
  assert.equal(file('ops.json').some(x=>x.name==='OtherFixture'),true);
  assert.equal(file('banned-players.json').find(x=>x.name==='AdminFixture').reason,'Persistence fixture');
  assert.equal(direct('apply',{...payload,nonce:randomBytes(16).toString('hex')}).status,'recorded');
  assert.equal(restored.otherConnected,true);
  assert.equal(direct('apply',{...kickPayload,nonce:randomBytes(16).toString('hex')}).status,'submitted');
  assert.equal(observe().otherConnected,true,'a duplicate original kick cannot disconnect the replacement session');
  evidence.push({case:'restart persisted ban/operator state and suppressed duplicate',
    operator:restored.otherOperator,vanilla:rcon('banlist players'),retry:'recorded'});
  evidence.push({case:'submitted kick retry after restart',serverStatus:'submitted',replacementStillConnected:true});
  console.log(JSON.stringify({method:'real Minecraft moderation lists and player objects; test-only packet completion',
    authenticatedClient:false,syntheticDiscordAuthority:true,productionMutationsEnabled:false,evidence},null,2));
}finally{writeFileSync(join(root,'moderation-trace.json'),JSON.stringify(trace,null,2));journal.close()}
