import {request} from 'node:https';
import {readFileSync as read} from 'node:fs';
import assert from 'node:assert/strict';
function call(who,command){return new Promise((resolve,reject)=>{
 const req=request(`https://127.0.0.1:${process.env.WS_PORT}/v1/economy`,{method:'POST',agent:false,ca:read('ca.pem'),minVersion:'TLSv1.3',signal:AbortSignal.timeout(12000),...(who?{cert:read(who+'.pem'),key:read(who+'.key')}:{})},res=>{
 assert.equal(res.socket.getProtocol(),'TLSv1.3');let text='';res.on('data',c=>text+=c);res.on('end',()=>resolve([res.statusCode,text]));});req.on('error',reject);req.end(command);
});}
const inspect='inspect minecraft:diamond',deny='prohibit minecraft:diamond';
const mode=process.argv[2];
if(mode==='first'){
 await assert.rejects(call(null,deny),/certificate required|alert bad certificate/i);console.log('PASS no certificate rejected');
 assert.deepEqual(await call('other',deny),[403,'']);console.log('PASS same CA wrong pin rejected');
 assert.match((await call('client',inspect))[1],/1 DE.*Offering: valued. Reward: valued/);
 const a=await call('client','recalculate');assert.match(a[1],/Current\./);assert.deepEqual(await call('client','recalculate'),a);console.log(a[1]);
 assert.deepEqual(await call('client','prohibit minecraft:unknown_fixture'),[400,'']);
 assert.deepEqual(await call('client',deny),[200,'minecraft:diamond prohibited in both directions.']);
}
const result=await call('client',inspect);assert.equal(result[0],200);assert.match(result[1],mode==='rollback'?/Offering: valued. Reward: valued/:/Offering: prohibited. Reward: prohibited/);console.log('PASS TLSv1.3',mode,result[1]);
