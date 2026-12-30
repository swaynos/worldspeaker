import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,realpath,writeFile,readFile,chmod,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {request} from 'node:https';
import {X509Certificate} from 'node:crypto';
import {AdministrativeJournal} from '../../companion/src/administration/journal.mjs';
import {AdministrativeExecutor} from '../../companion/src/administration/execution.mjs';
import {bindMutationIngress} from '../../companion/src/administration/mutation-ingress.mjs';
import {createIngressDispatch} from '../../companion/src/administration/ingress-dispatch.mjs';
import {invokeAdministrationIngress} from '../../companion/src/administration/client.mjs';
import {administrationServer} from './readonly-service.mjs';

const binding={agent:'zeus',account:'default',guild:'1000000000000000001',channel:'2000000000000000001'};
const origin={platform:'discord',guild:binding.guild,channel:binding.channel,
  sender:'323456789012345678',message:'423456789012345678'};
const target={server:'VoiceSurvival',worldId:'00000000-0000-4000-8000-000000000001'};
function host(t){
  let active=true,posting=true,reads=0;
  const context={agentId:'zeus',agentAccountId:'default',messageChannel:'discord',nativeChannelId:binding.channel,
    requesterSenderId:origin.sender,runId:'fixture-run',sessionId:'fixture-session',
    assertInvocationCurrent(){if(!active)throw Error('Invocation ended')}};
  const event={origin,runId:context.runId,sessionId:context.sessionId,slot:0,
    assertCurrent(){if(!active)throw Error('Native event ended')}};
  t.mock.method(globalThis,'fetch',async url=>{
    reads++;
    if(url.endsWith('/channels/'+binding.channel))return Response.json({id:binding.channel,type:0,
      guild_id:binding.guild,permission_overwrites:[]});
    if(url.endsWith('/guilds/'+binding.guild))return Response.json({id:binding.guild,
      roles:[{id:binding.guild,permissions:posting?'3072':'1024'}]});
    return Response.json({user:{id:origin.sender},roles:[]});
  });
  return {context,event,reads:()=>reads,revoke(){posting=false},end(){active=false},
    bind(send,eventOverride={},contextOverride={}){
      return bindMutationIngress({context:{...context,...contextOverride},binding,
        nativeEvent:{...event,...eventOverride},getDiscord:()=>({token:'fixture-only'}),send});
    }};
}
async function fixture(t){
  const root=await realpath(await mkdtemp(join(tmpdir(),'ws-ingress-')));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const ssl=(...args)=>execFileSync('openssl',args,{cwd:root,stdio:'pipe'});
  await writeFile(join(root,'conf'),'[req]\ndistinguished_name=dn\n[dn]\n[ca]\nbasicConstraints=critical,CA:TRUE\n[leaf]\nsubjectAltName=IP:127.0.0.1\nbasicConstraints=CA:FALSE\n');
  ssl('req','-new','-x509','-newkey','rsa:2048','-nodes','-days','1','-subj','/CN=IngressFixtureCA',
    '-config','conf','-extensions','ca','-out','ca.pem','-keyout','ca.key');
  for(const who of ['server','client','other']){
    ssl('req','-new','-newkey','rsa:2048','-nodes','-subj',`/CN=${who}`,'-out',who+'.csr','-keyout',who+'.key');
    ssl('x509','-req','-in',who+'.csr','-CA','ca.pem','-CAkey','ca.key','-set_serial',
      who==='server'?'1':who==='client'?'2':'3','-days','1','-extfile','conf','-extensions','leaf','-out',who+'.pem');
  }
  for(const name of ['ca.pem','client.pem','client.key'])await chmod(join(root,name),0o600);
  const [ca,cert,key,client,clientKey,other,otherKey]=await Promise.all(
    ['ca.pem','server.pem','server.key','client.pem','client.key','other.pem','other.key'].map(n=>readFile(join(root,n))));
  let captures=0,effects=0,capture=async()=>({target,state:{value:0}});
  const journal=new AdministrativeJournal(join(root,'operations.sqlite'));
  t.after(()=>journal.close());
  const handler={capture:async(...args)=>{captures++;return capture(...args)},apply(){effects++},verify(){throw Error('No execution')}};
  const executor=new AdministrativeExecutor({journal,target,handlers:{'player.ban':handler,'player.teleport':handler}});
  const dispatch=createIngressDispatch({executor,journal,binding});
  const server=administrationServer({ca,cert,key,clientFingerprint:new X509Certificate(client).fingerprint256},
    async()=>({server:'VoiceSurvival'}),{ingress:dispatch});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const config={endpoint:`https://127.0.0.1:${server.address().port}/v1/administration`,identity:root};
  const send=input=>invokeAdministrationIngress(config,input);
  const raw=(envelope,foreign=false)=>new Promise((resolve,reject)=>{
    const req=request(config.endpoint+'/ingress',{method:'POST',ca,cert:foreign?other:client,key:foreign?otherKey:clientKey,
      agent:false,headers:{'content-type':'application/json'}},res=>{
      res.resume();res.on('end',()=>resolve(res.statusCode));
    });req.on('error',reject);req.end(JSON.stringify(envelope));
  });
  return {root,journal,executor,send,raw,dispatch,server,config,captures:()=>captures,effects:()=>effects,
    setCapture(fn){capture=fn}};
}
const ban={operation:'player.ban',parameters:{player:'AdminFixture',reason:'Fixture only'}};

test('real pinned mutual TLS carries host-bound proposals, confirmations, duplicate lookup and cancellation without effects',async t=>{
  const f=await fixture(t),h=host(t),ingress=h.bind(f.send);
  const first=await ingress.propose(ban);
  assert.equal(first.record.state,'awaiting_confirmation');
  assert.equal(first.executionEnabled,false);
  assert.equal(f.captures(),1);
  assert.equal(h.reads(),3);
  const repeated=await ingress.propose(ban);
  assert.equal(repeated.record.id,first.record.id);
  assert.equal(repeated.record.duplicate,true);assert.equal(f.captures(),1);assert.equal(h.reads(),6);
  await assert.rejects(ingress.propose({...ban,parameters:{...ban.parameters,player:'OtherFixture'}}));
  const confirming=h.bind(f.send,{origin:{...origin,message:'423456789012345679'},
    confirmationFor:first.record.id,text:'yes'});
  assert.equal((await confirming.confirm()).record.state,'confirmed');
  assert.equal((await confirming.confirm()).record.duplicate,true);
  const cancelling=h.bind(f.send,{origin:{...origin,message:'423456789012345680'},cancellationFor:first.record.id});
  assert.equal((await cancelling.cancel()).record.state,'cancelled');
  assert.equal((await cancelling.status(first.record.id)).record.state,'cancelled');
  h.revoke();
  await assert.rejects(cancelling.status(first.record.id),/authority unavailable/);
  assert.equal(f.effects(),0);
});

test('mutation ingress rejects foreign certificates, execute requests, stale attestations and cross-origin identities',async t=>{
  const f=await fixture(t),h=host(t);
  let envelope;
  await h.bind(async input=>{envelope=input.envelope;return {fixture:true}}).propose(ban);
  assert.equal(await f.raw(envelope,true),403);
  assert.equal(await f.raw({...envelope,action:'execute'}),400);
  assert.equal(await f.raw({...envelope,authorization:{issuedAt:Date.now()-10000,expiresAt:Date.now()-5000}}),400);
  assert.equal(await f.raw({...envelope,authorization:{issuedAt:Date.now(),expiresAt:Date.now()+60000}}),400);
  assert.equal(await f.raw({...envelope,event:{...envelope.event,origin:{...origin,channel:'2000000000000000002'}}}),400);
  let guards=0;
  await assert.rejects(invokeAdministrationIngress(f.config,{envelope,assertCurrent(){
    if(++guards===3)throw Error('Invocation ended before send');
  }}),/invocation unavailable/);
  assert.equal(f.captures(),0);assert.equal(f.effects(),0);
  const first=await h.bind(f.send).propose(ban);
  assert.equal(await f.raw({...envelope,action:'status',payload:{id:first.record.id},
    event:{...envelope.event,origin:{...origin,sender:'323456789012345679'}}}),400);
});

test('closing the authenticated request while capture waits prevents late journal preparation',{timeout:15000},async t=>{
  const f=await fixture(t),h=host(t);
  let enter,release,aborted;
  const entered=new Promise(resolve=>{enter=resolve});
  const remoteAborted=new Promise(resolve=>{aborted=resolve});
  f.setCapture((_parameters,{signal})=>new Promise(resolve=>{
    signal.addEventListener('abort',aborted,{once:true});
    release=()=>resolve({target,state:{value:0}});enter();
  }));
  const controller=new AbortController();
  const outcome=h.bind(f.send).propose(ban,controller.signal);
  const rejected=assert.rejects(outcome,/transport unavailable|Invocation ended|outcome unavailable/);
  await entered;
  h.end();controller.abort();
  await rejected;
  await remoteAborted;
  release();
  await new Promise(setImmediate);
  assert.equal(f.journal.find(origin,0),undefined);
  assert.equal(f.effects(),0);
});

test('model fields cannot supply native identity, slots, confirmation text or an ambiguous confirmation target',async t=>{
  const h=host(t);let sends=0;
  const ingress=h.bind(async()=>{sends++});
  for(const delta of [{origin},{slot:1},{text:'yes'},{confirmationFor:'a'.repeat(64)}])
    assert.throws(()=>ingress.propose({...ban,...delta}));
  assert.throws(()=>ingress.confirm());
  for(const delta of [{origin:{...origin,sender:'323456789012345679'}},{slot:32},{runId:'other-run'}])
    assert.throws(()=>h.bind(async()=>{},delta),/ingress unavailable/);
  assert.throws(()=>h.bind(async()=>{}, {},{messageChannel:'worldspeaker'}),/ingress unavailable/);
  assert.equal(sends,0);
});

test('no attestation can be sent after the host invocation expires',async t=>{
  const h=host(t);let sends=0;
  const ingress=h.bind(async()=>{sends++});
  h.end();
  await assert.rejects(ingress.propose(ban),/Invocation ended/);
  assert.equal(sends,0);
});

test('an attestation expiring during capture cannot create a late executable proposal',async t=>{
  const f=await fixture(t),h=host(t);
  let envelope;
  await h.bind(async input=>{envelope=input.envelope;return {fixture:true}}).propose(ban);
  let clock=1000;
  const dispatch=createIngressDispatch({executor:f.executor,journal:f.journal,binding,now:()=>clock});
  envelope.authorization={issuedAt:1000,expiresAt:1001};
  f.setCapture(async()=>{clock=1002;return {target,state:{value:0}}});
  await assert.rejects(dispatch(envelope,{assertCurrent(){}}),/expired|authority unavailable/);
  assert.equal(f.journal.find(origin,0),undefined);
  assert.equal(f.effects(),0);
});
