// Real scheduled Minecraft effects; synthetic native/Discord authority.
import assert from 'node:assert/strict';
import {readFileSync,statSync} from 'node:fs';
import {join} from 'node:path';
import {randomBytes,createHash} from 'node:crypto';
import {setTimeout} from 'node:timers/promises';
import {AdministrativeScheduler} from '../../companion/src/administration/scheduling.mjs';
import {createWorldMutationHandlers} from '../../companion/src/administration/world-handler.mjs';
import {dockerWorldMutationTransport} from '../../companion/src/administration/whitelist-handler.mjs';

const root=process.env.WS_WHITELIST_FIXTURE,container=process.env.WS_WHITELIST_CONTAINER;
if(!root||!/^WorldspeakerWhitelistFixture-[0-9a-f]{12}$/.test(container??''))throw Error('Disposable scheduling fixture required');
const target={server:'VoiceSurvival',worldId:process.env.WS_WHITELIST_WORLD};
const binding={guild:'1000000000000000001',channel:'2000000000000000001',agent:'zeus',account:'default'};
const sender='323456789012345678';
let posting=true,reads=0,dispatches=0,loseNext=false;
const originalFetch=globalThis.fetch;
globalThis.fetch=async url=>{
  reads++;
  if(url.endsWith('/channels/'+binding.channel))return Response.json({id:binding.channel,type:0,guild_id:binding.guild,permission_overwrites:[]});
  if(url.endsWith('/guilds/'+binding.guild))return Response.json({id:binding.guild,roles:[{id:binding.guild,permissions:posting?'3072':'1024'}]});
  return Response.json({user:{id:sender},roles:[]});
};
const direct=dockerWorldMutationTransport(container);
const transport=(action,request)=>{
  if(action==='apply')dispatches++;
  const response=direct(action,request);
  if(action==='apply'&&loseNext){loseNext=false;throw Error('Deliberately lost scheduled acknowledgement')}
  return response;
};
const options={path:join(root,'schedules.sqlite'),binding,target,getDiscord:()=>({token:'fixture-only'}),
  capabilityRevision:createHash('sha256').update(readFileSync(join(root,'scheduling-live.mjs')))
    .update(readFileSync(join(root,'whitelist-administration.jar'))).digest('hex'),
  handlers:createWorldMutationHandlers({target,transport}),enabled:true};
let scheduler=new AdministrativeScheduler(options),eventId=423456789012349000n;
const actor=message=>({origin:{platform:'discord',guild:binding.guild,channel:binding.channel,sender,message},
  assertCurrent(){},async authorize(){}});
async function proposed(operation,parameters){
  const origin=actor(String(++eventId)),startAt=Date.now()+1500;
  const proposal=await scheduler.propose({operation,parameters,timing:{startAt,repeatEveryMillis:0,maxOccurrences:1}},origin);
  const confirming=actor(String(++eventId));
  await scheduler.confirm(proposal.schedule.id,'yes',confirming);
  return {id:proposal.schedule.id,startAt,confirming};
}
const due=async schedule=>setTimeout(Math.max(0,schedule.startAt-Date.now()));
const inspect=(operation,parameters)=>direct('inspect',{version:1,nonce:randomBytes(16).toString('hex'),target,operation,arguments:parameters});
const evidence=[];
try{
  const first=await proposed('world.time.set',{dimension:'minecraft:overworld',ticks:6000});
  assert.deepEqual((await scheduler.tick()).results,[]);
  const readsBeforeForeign=reads,dispatchesBeforeForeign=dispatches;
  for(const changed of [
    {binding:{...binding,account:'foreign-account'}},
    {binding:{...binding,agent:'foreign-agent'}},
    {target:{...target,worldId:'00000000-0000-4000-8000-000000000002'}}
  ]){
    let foreign;
    try{
      assert.throws(()=>{foreign=new AdministrativeScheduler({...options,...changed,now:()=>Date.now()+86400000})},
        /Schedule store binding mismatch/);
    }finally{foreign?.close()}
  }
  assert.equal(reads,readsBeforeForeign);assert.equal(dispatches,dispatchesBeforeForeign);
  evidence.push({case:'foreign account, agent and world cannot adopt schedule store',
    rejectedBindings:3,additionalPermissionReads:0,additionalDispatches:0});
  scheduler.close();scheduler=new AdministrativeScheduler(options);
  await due(first);
  const beforeReads=reads,applied=(await scheduler.tick()).results[0];
  assert.equal(applied.state,'verified');assert.equal(reads-beforeReads,6);
  assert.equal(JSON.parse(readFileSync(join(root,'state',applied.id+'.json'),'utf8')).state,'verified');
  const observed=inspect('world.time.set',{dimension:'minecraft:overworld',ticks:6000});
  assert.ok(observed.observation.ticks>=6000);
  evidence.push({case:'real one-time delegation after schedule-store reopen',state:applied.state,
    occurrenceId:applied.id,permissionReads:6,observedTicks:observed.observation.ticks});
  const count=dispatches;
  assert.deepEqual((await scheduler.tick()).results,[]);assert.equal(dispatches,count);
  evidence.push({case:'repeated due scan',additionalDispatches:0});

  const revoked=await proposed('world.weather.set',{dimension:'minecraft:overworld',weather:'rain',durationSeconds:60});
  posting=false;await due(revoked);
  const beforeRevoked=dispatches,result=(await scheduler.tick()).results[0];
  assert.equal(result.state,'denied');assert.equal(dispatches,beforeRevoked);
  assert.throws(()=>statSync(join(root,'state',result.id+'.json')),/ENOENT/);
  evidence.push({case:'posting permission revoked before occurrence',state:'denied',additionalDispatches:0,serverLedgerCreated:false});
  posting=true;
  const cancelled=await proposed('world.time.set',{dimension:'minecraft:overworld',ticks:18000});
  await scheduler.cancel(cancelled.id,actor(String(++eventId)));
  await due(cancelled);
  assert.deepEqual((await scheduler.tick()).results,[]);assert.equal(dispatches,beforeRevoked);
  evidence.push({case:'cancelled future delegation',additionalDispatches:0});

  const uncertain=await proposed('world.time.set',{dimension:'minecraft:overworld',ticks:9000});
  await due(uncertain);loseNext=true;
  const unknown=(await scheduler.tick()).results[0];assert.equal(unknown.state,'unknown');
  assert.equal(JSON.parse(readFileSync(join(root,'state',unknown.id+'.json'),'utf8')).state,'verified');
  const unknownCount=dispatches;
  scheduler.close();scheduler=new AdministrativeScheduler(options);
  assert.deepEqual(scheduler.recoverInterrupted(),[]);
  assert.deepEqual((await scheduler.tick()).results,[]);assert.equal(dispatches,unknownCount);
  const status=await scheduler.status(uncertain.id,actor(String(++eventId)));
  assert.equal(status.schedule.state,'paused');assert.equal(status.occurrences[0].state,'unknown');
  evidence.push({case:'lost acknowledgement pauses durable delegation',occurrenceState:'unknown',
    serverLedgerState:'verified',afterReopenDispatches:0,scheduleState:'paused'});
  console.log(JSON.stringify({method:'actual wall-time scheduled effects in isolated Minecraft; synthetic Discord authority',
    productionSchedulingEnabled:false,evidence},null,2));
}finally{globalThis.fetch=originalFetch;scheduler.close()}
