import WebSocket from 'ws';
import {readFileSync} from 'node:fs';
import {once} from 'node:events';
import {randomBytes,createHmac} from 'node:crypto';
import assert from 'node:assert/strict';
const dir=process.argv[2],read=f=>readFileSync(dir+'/'+f);
const addr=JSON.parse(read('companion/startup.json')).server.endpoint;
const ca=read('ca.pem');
for(const [opts,code] of [[{},/ISSUER|SELF_SIGNED|VERIFY_LEAF/],[{ca,servername:'wrong.invalid'},/ALTNAME/]]){
 const bad=new WebSocket(addr,opts);const [error]=await once(bad,'error');assert.match(error.code,code);console.log('PASS rejected',error.code);
}
let saved;
for(const mode of ['valid','replay','wrongKey','fresh']){
 const ws=new WebSocket(addr,{ca});const [data]=await once(ws,'message');const f=JSON.parse(data);assert.equal(f.type,'challenge');assert.equal(ws._socket.getProtocol(),'TLSv1.3');
 const {challenge,deploymentId,manifestSha256,protocol,serverId,worldId,characterId,agentId,configurationHandshakeVersion,configSetSha256}=f;
 const fields={challenge,nonce:randomBytes(32).toString('base64url'),deploymentId,manifestSha256,protocol,minecraftVersion:'26.3',fabricLoaderVersion:'0.20.1',fabricApiVersion:'0.169.0+26.3',javaMajor:25,javaVendor:'Eclipse Adoptium',javaRuntimeVersion:'25.0.5.1+2-LTS',serverId,worldId,characterId,agentId,configurationHandshakeVersion,configSetSha256};
 const key=mode==='wrongKey'?randomBytes(32):Buffer.from(read('companion/peer.key').toString(),'base64url');
 const hello={type:'hello',...fields,proof:createHmac('sha256',key).update([protocol,'client',...Object.values(fields)].join('\n')).digest('base64url')};
 if(mode==='valid')saved=hello;else assert.notEqual(challenge,saved.challenge);
 const closed=once(ws,'close');ws.send(JSON.stringify(mode==='replay'?saved:hello));
 if(mode==='valid'||mode==='fresh'){assert.equal(JSON.parse((await once(ws,'message'))[0]).type,'welcome');ws.close();await closed;}
 else assert.equal((await closed)[0],4001);
 console.log('PASS TLSv1.3',mode);
}
