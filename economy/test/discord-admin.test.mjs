import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,readFileSync,writeFileSync,chmodSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {X509Certificate} from 'node:crypto';
import {adminServer} from '../src/admin.mjs';
import {registerAdmin} from '../../companion/src/discord-admin.mjs';
import {inspectWorkspace,assessWorkspace} from '../src/operator.mjs';

test('Discord channel gate and private operator over mutual TLS',async t=>{
 const d=mkdtempSync(join(tmpdir(),'ws-admin-')),root=join(d,'workspace');
 t.after(()=>rmSync(d,{recursive:true,force:true}));
 execFileSync(process.execPath,['economy/test/prepare-player-runtime.mjs',root]);
 const ssl=(...args)=>execFileSync('openssl',args,{cwd:d,stdio:'pipe'});
 writeFileSync(join(d,'conf'),'[req]\ndistinguished_name=dn\n[dn]\n[ca]\nbasicConstraints=critical,CA:TRUE\n[leaf]\nsubjectAltName=IP:127.0.0.1\nbasicConstraints=CA:FALSE\n');
 ssl('req','-new','-x509','-newkey','rsa:2048','-nodes','-days','1','-subj','/CN=FixtureCA','-config','conf','-extensions','ca','-out','ca.pem','-keyout','ca.key');
 for(const who of ['server','client']){
  ssl('req','-new','-newkey','rsa:2048','-nodes','-subj',`/CN=${who}`,'-out',who+'.csr','-keyout',who+'.key');
  ssl('x509','-req','-in',who+'.csr','-CA','ca.pem','-CAkey','ca.key','-set_serial',who==='server'?'1':'2','-days','1','-extfile','conf','-extensions','leaf','-out',who+'.pem');
 }
 const read=n=>readFileSync(join(d,n));
 for(const n of ['client.key','client.pem','ca.pem'])chmodSync(join(d,n),0o600);
 const server=adminServer(root,{cert:read('server.pem'),key:read('server.key'),ca:read('ca.pem'),clientFingerprint:new X509Certificate(read('client.pem')).fingerprint256});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>server.close());
 let requests=0;server.on('request',()=>requests++);
 let command;const channel='123456789012345678',guild='223456789012345678',sender='323456789012345678',other='423456789012345678';
 let posting=true,discordReads=0;
 t.mock.method(globalThis,'fetch',async (url,options)=>{
  assert.equal(options.headers.Authorization,'Bot fixture-only');
  discordReads++;
  if(url===`https://discord.com/api/v10/channels/${channel}`)
   return Response.json({id:channel,guild_id:guild,type:0,permission_overwrites:[]});
  if(url===`https://discord.com/api/v10/guilds/${guild}`)
   return Response.json({id:guild,roles:[{id:guild,permissions:posting?'3072':'1024'}]});
  if([sender,other].some(id=>url===`https://discord.com/api/v10/guilds/${guild}/members/${id}`))
   return Response.json({user:{id:url.split('/').at(-1)},roles:[]});
  throw Error('Unexpected Discord lookup');
 });
 registerAdmin({config:{channels:{discord:{token:'fixture-only'}}},pluginConfig:{administration:{channel,account:'default',identity:d,endpoint:`https://127.0.0.1:${server.address().port}/v1/economy`}},registerCommand:c=>command=c});
 const call=(args,changes={})=>command.handler({channel:'discord',channelId:channel,accountId:'default',senderId:sender,isAuthorizedSender:true,from:`discord:channel:${channel}`,args,...changes});
 for(const change of [{isAuthorizedSender:'true'},{isAuthorizedSender:undefined},{channelId:'discord'},{channel:'worldspeaker'},{channelId:'worldspeaker'},{accountId:'other'},{from:'discord:channel:999'},{from:'discord:100'},{messageThreadId:'123'},{threadParentId:channel},{senderId:undefined},{gatewayClientScopes:[]}])assert.deepEqual(await call('prohibit minecraft:diamond',change),{text:'Unavailable here.'});
 assert.equal(requests,0);assert.equal(discordReads,0);
 const active=await inspectWorkspace(root);
 assert.match((await call('status')).text,/^Operator selection [a-f0-9]{64}.*Minecraft adoption: unconfirmed[.]$/,
  'an operator readback cannot claim that Minecraft has adopted the revision');
 for(const isAuthorizedSender of [true,false])assert.match((await call('inspect minecraft:diamond',{isAuthorizedSender})).text,/1 DE.*valued/);
 const authorizedRequests=requests;
 posting=false;
 for(const isAuthorizedSender of [true,false])assert.deepEqual(await call('prohibit minecraft:diamond',{isAuthorizedSender}),{text:'Posting permission unavailable.'});
 assert.equal(requests,authorizedRequests);
 posting=true;
 for(let i=0;i<2;i++)assert.equal((await call('recalculate')).text,`Recalculated saved inputs: ${active.hash}. Current.`);
 for(let i=0;i<2;i++)assert.match((await call('prohibit minecraft:diamond',{senderId:other,isAuthorizedSender:false})).text,/prohibited in both directions/);
 const stack=[{id:'minecraft:diamond',count:'1'}];
 const result=await assessWorkspace(root,{offering:stack,reward:stack},{requireActive:true});
 for(const side of ['offering','reward'])assert.equal(result[side].outcome,'prohibited');
 const rules=JSON.parse(readFileSync(join(root,'config/exchange/policy.json'))).prohibitions;
 assert.equal(rules.length,2);assert.equal(rules[0].targets.items.length,4);
 assert.match((await call('inspect minecraft:diamond')).text,/Offering: prohibited. Reward: prohibited/);
 const before=requests;
 posting=false;
 for(const isAuthorizedSender of [true,false])for(const args of ['refresh','activate '+active.hash])
  assert.deepEqual(await call(args,{isAuthorizedSender}),{text:'Posting permission unavailable.'});
 assert.equal(requests,before);posting=true;
 const draft=(await call('refresh')).text.match(/^Built ([a-f0-9]{64})\./)[1];
 assert.notEqual(draft,active.hash);
 assert.equal((await inspectWorkspace(root)).hash,active.hash);
 assert.match((await call('activate '+active.hash)).text,/Outcome unverified/);
 assert.equal((await call('activate '+draft,{isAuthorizedSender:false})).text,`Operator selection ${draft}. Minecraft adoption: unconfirmed.`);
 assert.match((await call('inspect minecraft:diamond')).text,/Offering: prohibited. Reward: prohibited/);
});
