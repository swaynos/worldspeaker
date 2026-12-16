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
 let command;const channel='123456789012345678';
 registerAdmin({pluginConfig:{administration:{channel,account:'default',identity:d,endpoint:`https://127.0.0.1:${server.address().port}/v1/economy`}},registerCommand:c=>command=c});
 const call=(args,changes={})=>command.handler({channel:'discord',channelId:channel,accountId:'default',senderId:'100',isAuthorizedSender:true,from:`discord:channel:${channel}`,args,...changes});
 for(const change of [{isAuthorizedSender:false},{isAuthorizedSender:undefined},{channelId:'discord'},{channel:'worldspeaker'},{channelId:'worldspeaker'},{accountId:'other'},{from:'discord:channel:999'},{from:'discord:100'},{messageThreadId:'123'},{threadParentId:channel},{senderId:undefined},{gatewayClientScopes:[]}])assert.deepEqual(await call('prohibit minecraft:diamond',change),{text:'Unavailable here.'});
 assert.equal(requests,0);
 const active=await inspectWorkspace(root);
 assert.match((await call('inspect minecraft:diamond')).text,/1 DE.*valued/);
 for(let i=0;i<2;i++)assert.equal((await call('recalculate')).text,`Recalculated saved inputs: ${active.hash}. Current.`);
 for(let i=0;i<2;i++)assert.match((await call('prohibit minecraft:diamond',{senderId:'200'})).text,/prohibited in both directions/);
 const stack=[{id:'minecraft:diamond',count:'1'}];
 const result=await assessWorkspace(root,{offering:stack,reward:stack},{requireActive:true});
 for(const side of ['offering','reward'])assert.equal(result[side].outcome,'prohibited');
 const rules=JSON.parse(readFileSync(join(root,'config/exchange/policy.json'))).prohibitions;
 assert.equal(rules.length,2);assert.equal(rules[0].targets.items.length,4);
 assert.match((await call('inspect minecraft:diamond')).text,/Offering: prohibited. Reward: prohibited/);
});
