import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {request} from 'node:https';
import {X509Certificate} from 'node:crypto';
import {administrationServer,readMinecraft} from './readonly-service.mjs';
import {invokeAdministration} from '../../companion/src/administration/client.mjs';
import {operationCatalogue} from '../../companion/src/administration/operation-catalogue.mjs';

test('Minecraft observations execute only fixed commands against VoiceSurvival',async()=>{
  const calls=[];
  const execute=async(command,args,options)=>{
    calls.push({command,args,options});
    return {stdout:args[0]==='inspect'?'{"running":true,"health":"healthy","startedAt":"2026-12-29"}':
      'There are 2 of a max of 20 players online: Steve, Alex\n'};
  };
  assert.equal((await readMinecraft('server.status',execute)).scope,'container_only');
  assert.deepEqual((await readMinecraft('players.list',execute)).players,['Steve','Alex']);
  assert.equal(calls[0].command,'docker');
  assert.equal(calls[0].args.at(-1),'VoiceSurvival');
  assert.deepEqual(calls[1].args,['exec','VoiceSurvival','rcon-cli','list']);
  await assert.rejects(readMinecraft('service.restart',execute),/Unsupported/);
  assert.equal(calls.length,2);
});
test('malformed and inconsistent player output is never reported as verified',async()=>{
  for(const stdout of ['There are 2 of a max of 20 players online: Steve','Injected server text',
    'There are 1 of a max of 20 players online: Steve;op Bob']){
    await assert.rejects(readMinecraft('players.list',async()=>({stdout})),/Invalid/);
  }
});
test('real mutual TLS transport admits pinned clients and rejects invalid requests',async t=>{
  const root=await mkdtemp(join(tmpdir(),'ws-readonly-admin-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const ssl=(...args)=>execFileSync('openssl',args,{cwd:root,stdio:'pipe'});
  await writeFile(join(root,'conf'),'[req]\ndistinguished_name=dn\n[dn]\n[ca]\nbasicConstraints=critical,CA:TRUE\n[leaf]\nsubjectAltName=IP:127.0.0.1\nbasicConstraints=CA:FALSE\n');
  ssl('req','-new','-x509','-newkey','rsa:2048','-nodes','-days','1','-subj','/CN=FixtureCA',
    '-config','conf','-extensions','ca','-out','ca.pem','-keyout','ca.key');
  for(const who of ['server','client','other']){
    ssl('req','-new','-newkey','rsa:2048','-nodes','-subj',`/CN=${who}`,'-out',who+'.csr','-keyout',who+'.key');
    ssl('x509','-req','-in',who+'.csr','-CA','ca.pem','-CAkey','ca.key','-set_serial',who==='server'?'1':who==='client'?'2':'3',
      '-days','1','-extfile','conf','-extensions','leaf','-out',who+'.pem');
  }
  // The production client requires owner-only identity files.
  for(const name of ['ca.pem','client.pem','client.key']){
    const data=await readFile(join(root,name));await writeFile(join(root,name),data,{mode:0o600});
    const {chmod}=await import('node:fs/promises');await chmod(join(root,name),0o600);
  }
  const read=name=>readFile(join(root,name));
  const [ca,cert,key,client,other,otherKey]=await Promise.all(['ca.pem','server.pem','server.key','client.pem','other.pem','other.key'].map(read));
  let reads=0;
  const server=administrationServer({ca,cert,key,clientFingerprint:new X509Certificate(client).fingerprint256},
    async operation=>{reads++;if(reads===2)throw Error('offline');return {operation,players:['Steve']}});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const endpoint=`https://127.0.0.1:${server.address().port}/v1/administration`;
  const input={operation:'players.list',callId:'call',requester:{sessionId:'session',runId:'run'},assertCurrent(){}};
  const result=await invokeAdministration({endpoint,identity:root},input);
  assert.equal(result.status,'verified');assert.deepEqual(result.observation.players,['Steve']);
  assert.equal((await invokeAdministration({endpoint,identity:root},{...input,callId:'second'})).status,'unavailable');
  function raw(body,identity={cert:client,key:execFileSync('cat',[join(root,'client.key')])},path=endpoint){
    return new Promise((resolve,reject)=>{
      const req=request(path,{method:'POST',ca,...identity,minVersion:'TLSv1.3',agent:false,
        headers:{'content-type':'application/json'}},res=>{
        res.resume();res.on('end',()=>resolve(res.statusCode));
      });req.on('error',reject);req.end(JSON.stringify(body));
    });
  }
  assert.equal(await raw({version:1,requestId:'a'.repeat(64),operation:'service.restart'}),400);
  for(const {name} of operationCatalogue){
    assert.equal(await raw({version:1,requestId:'a'.repeat(64),operation:name}),400,
      `the deployed read-only interface must not admit ${name}`);
  }
  assert.equal(await raw({version:1,requestId:'a'.repeat(64),operation:'players.list',command:'op Steve'}),400);
  assert.equal(await raw({version:1,requestId:'a'.repeat(64),operation:'players.list'},{cert:other,key:otherKey}),403);
  assert.equal(await raw({version:2,requestId:'a'.repeat(64),action:'propose'},
    {cert:client,key:await readFile(join(root,'client.key'))},endpoint+'/ingress'),400,
    'the default read-only service must not expose optional proposal ingress');
  assert.equal(reads,2);
});
