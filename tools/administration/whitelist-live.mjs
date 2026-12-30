// Runs only in the disposable server-host fixture, never through Discord or production.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFileSync,statSync} from 'node:fs';
import {join} from 'node:path';
import {randomBytes} from 'node:crypto';
import {inflateRawSync} from 'node:zlib';
import {setTimeout} from 'node:timers/promises';
import {AdministrativeJournal} from '../../companion/src/administration/journal.mjs';
import {AdministrativeExecutor} from '../../companion/src/administration/execution.mjs';
import {createWhitelistHandlers,dockerWhitelistTransport} from '../../companion/src/administration/whitelist-handler.mjs';

const root=process.env.WS_WHITELIST_FIXTURE;
const container=process.env.WS_WHITELIST_CONTAINER;
const worldId=process.env.WS_WHITELIST_WORLD;
if(!root||!/^WorldspeakerWhitelistFixture-[0-9a-f]{12}$/.test(container??''))
  throw Error('Disposable whitelist fixture identity required');
const target={server:'VoiceSurvival',worldId};
const actor={platform:'discord',guild:'1000000000000000001',channel:'2000000000000000001',
  sender:'323456789012345678',message:'423456789012345678'};
// Explicit test authority only. This is NOT genuine Discord authorization evidence.
const authority={origin:actor,assertCurrent(){},async authorize(){}};
let journal=new AdministrativeJournal(join(root,'operations.sqlite'));
let applyCalls=0,loseNextAck=false,lastApply,raceNext=false;
const direct=dockerWhitelistTransport(container);
const transport=dockerWhitelistTransport(container,(program,args,options)=>{
  if(args[3].startsWith('wswhitelist apply ')){
    applyCalls++;
    const token=args[3].split(' ')[2];
    lastApply=JSON.parse((token.startsWith('z_')?inflateRawSync(Buffer.from(token.slice(2),'base64url'),
      {maxOutputLength:4096}):Buffer.from(token,'base64url')).toString());
    if(raceNext){
      raceNext=false;
      const raced=direct('apply',{...lastApply,nonce:randomBytes(16).toString('hex'),
        operationId:randomBytes(32).toString('hex')});
      assert.equal(raced.status,'verified');
    }
    const result=execFileSync(program,args,options);
    if(loseNextAck){loseNextAck=false;throw Error('Deliberately lost test acknowledgement')}
    return result;
  }
  return execFileSync(program,args,options);
});
const handlers=createWhitelistHandlers({target,dataDirectory:join(root,'data'),transport});
const executor=()=>new AdministrativeExecutor({journal,target,handlers,mutationsEnabled:true,timeoutMillis:60000});
let engine=executor();
const evidence=[];
function disk(){
  return JSON.parse(readFileSync(join(root,'data/whitelist.json'),'utf8'));
}
function vanilla(){
  return execFileSync('docker',['exec',container,'rcon-cli','whitelist list'],{encoding:'utf8',timeout:5000}).trim();
}
async function propose(operation,slot){
  return engine.propose({origin:actor,slot,operation,parameters:{player:'AdminFixture'}},authority);
}
async function apply(operation,slot){
  const proposal=await propose(operation,slot);
  const outcome=await engine.execute(proposal.id,authority);
  return {proposal,outcome};
}
try{
  assert.equal(disk().length,0);
  const add=await apply('whitelist.add',0);
  assert.equal(add.outcome.state,'verified');assert.equal(disk().length,1);
  assert.match(vanilla(),/AdminFixture/);
  const beforeDuplicate=applyCalls;
  assert.equal((await engine.execute(add.proposal.id,authority)).duplicate,true);
  assert.equal(applyCalls,beforeDuplicate);
  evidence.push({case:'whitelist.add',journalState:add.outcome.state,diskEntries:disk().length,vanilla:vanilla(),
    duplicateDispatched:false});

  const remove=await apply('whitelist.remove',1);
  assert.equal(remove.outcome.state,'verified');assert.equal(disk().length,0);
  assert.doesNotMatch(vanilla(),/AdminFixture/);
  evidence.push({case:'whitelist.remove',journalState:remove.outcome.state,diskEntries:0,vanilla:vanilla()});

  const stale=await propose('whitelist.add',2);
  const profile=stale.parameters.precondition.state.profile;
  const changed=direct('apply',{version:1,nonce:randomBytes(16).toString('hex'),target,profile,
    operation:'whitelist.add',operationId:randomBytes(32).toString('hex'),expected:stale.parameters.precondition,
    admissionDeadline:Date.now()+1000});
  assert.equal(changed.status,'verified');
  const beforeStale=applyCalls;
  assert.equal((await engine.execute(stale.id,authority)).state,'failed');
  assert.equal(applyCalls,beforeStale);
  evidence.push({case:'stale proposal rejected before dispatch',additionalDispatches:0});
  assert.equal((await apply('whitelist.remove',3)).outcome.state,'verified');

  const race=await propose('whitelist.add',4);
  raceNext=true;
  assert.equal((await engine.execute(race.id,authority)).state,'unknown');
  assert.equal(disk().length,1);
  // Server-side comparison rejects the original request after the other actor changes state.
  assert.throws(()=>statSync(join(root,'state',race.id+'.json')),/ENOENT/);
  evidence.push({case:'cross-process compare-and-apply race',journalState:'unknown',originalServerLedgerCreated:false});
  assert.equal((await apply('whitelist.remove',5)).outcome.state,'verified');

  const uncertain=await propose('whitelist.add',6);
  loseNextAck=true;
  assert.equal((await engine.execute(uncertain.id,authority)).state,'unknown');
  assert.equal(disk().length,1);assert.match(vanilla(),/AdminFixture/);
  const originalPayload=structuredClone(lastApply);
  const ledgerPath=join(root,'state',uncertain.id+'.json');
  const ledgerBefore=readFileSync(ledgerPath,'utf8');
  assert.equal(JSON.parse(ledgerBefore).state,'verified');
  journal.close();
  journal=new AdministrativeJournal(join(root,'operations.sqlite'));journal.recoverInterrupted();engine=executor();
  const calls=applyCalls;
  assert.equal((await engine.execute(uncertain.id,authority)).duplicate,true);
  assert.equal(applyCalls,calls);
  const duplicate=direct('apply',{...originalPayload,nonce:randomBytes(16).toString('hex')});
  assert.equal(duplicate.status,'recorded');assert.equal(readFileSync(ledgerPath,'utf8'),ledgerBefore);
  evidence.push({case:'lost acknowledgement and journal reopen',journalState:'unknown',serverLedgerState:'verified',
    duplicateServerStatus:duplicate.status,additionalExecutorDispatches:0});

  const oldEpoch=direct('inspect',{version:1,nonce:randomBytes(16).toString('hex'),target,profile}).snapshot.state.serverEpoch;
  execFileSync('docker',['restart','--time','120',container],{timeout:150000,stdio:'pipe'});
  let current;
  const deadline=Date.now()+90000;
  while(Date.now()<deadline){
    try{
      current=direct('inspect',{version:1,nonce:randomBytes(16).toString('hex'),target,profile});
      if(current.status==='observed')break;
    }catch{}
    await setTimeout(250);
  }
  assert.equal(current?.status,'observed');
  assert.notEqual(current.snapshot.state.serverEpoch,oldEpoch);
  assert.equal(current.snapshot.state.listed,true);assert.equal(current.snapshot.state.persisted,true);
  assert.match(vanilla(),/AdminFixture/);
  const afterRestart=direct('apply',{...originalPayload,nonce:randomBytes(16).toString('hex')});
  assert.equal(afterRestart.status,'recorded');
  assert.equal(readFileSync(ledgerPath,'utf8'),ledgerBefore);
  evidence.push({case:'Minecraft restart persistence',runtimeListed:true,persistedListed:true,
    serverEpochChanged:true,duplicateServerStatus:afterRestart.status});

  const wrong=direct('inspect',{version:1,nonce:randomBytes(16).toString('hex'),
    target:{...target,worldId:'00000000-0000-4000-8000-000000000000'},profile});
  assert.equal(wrong.status,'rejected');
  evidence.push({case:'foreign world identity',status:wrong.status});
  console.log(JSON.stringify({method:'isolated real Minecraft 26.3 + Fabric, synthetic Discord authority',
    container,worldId,productionMutationsEnabled:false,evidence},null,2));
}finally{journal.close()}
