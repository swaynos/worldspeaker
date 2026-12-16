import {request} from 'node:https';
import {readFileSync as read,writeFileSync as write,renameSync} from 'node:fs';
import assert from 'node:assert/strict';
function call(who,command){return new Promise((resolve,reject)=>{
 const req=request(`https://127.0.0.1:${process.env.WS_PORT}/v1/economy`,{method:'POST',agent:false,ca:read('ca.pem'),minVersion:'TLSv1.3',signal:AbortSignal.timeout(12000),...(who?{cert:read(who+'.pem'),key:read(who+'.key')}:{})},res=>{
 assert.equal(res.socket.getProtocol(),'TLSv1.3');let text='';res.on('data',c=>text+=c);res.on('end',()=>resolve([res.statusCode,text]));});req.on('error',reject);req.end(command);
});}
const inspect='inspect minecraft:diamond',deny='prohibit minecraft:diamond';
const mode=process.argv[2];
const invoke=async(command,status=200)=>{
 const [code,text]=await call('client',command);
 assert.equal(code,status,command);return text;
};
const refresh=async()=> (await invoke('refresh')).match(/^Built ([a-f0-9]{64})\./)[1];
const activate=async hash=>assert.equal(await invoke('activate '+hash),`Active ${hash}.`);
if(process.env.WS_TEST_SNAPSHOT && mode==='first'){
 const original=await refresh();write('baseline',original);
 await invoke(inspect,400);
 await activate(original);
 const file=process.env.WS_ROOT+'/snapshot.json',bytes=read(file),snapshot=JSON.parse(bytes);
 const replace=data=>{write(file+'.tmp',data,{mode:0o600});renameSync(file+'.tmp',file);};
 snapshot.recipes.pop();replace(JSON.stringify(snapshot));
 try {await invoke(inspect,400);await invoke('activate '+original,400);}
 finally {replace(bytes);}
 console.log('PASS draft inactive; stale snapshot refused for assessment and activation',original);
}
if(mode==='first'){
 await assert.rejects(call(null,deny),/certificate required|alert bad certificate/i);console.log('PASS no certificate rejected');
 assert.deepEqual(await call('other',deny),[403,'']);console.log('PASS same CA wrong pin rejected');
 assert.match((await call('client',inspect))[1],/1 DE.*Offering: valued. Reward: valued/);
 const a=await call('client','recalculate');assert.match(a[1],/Current\./);assert.deepEqual(await call('client','recalculate'),a);console.log(a[1]);
 assert.deepEqual(await call('client','prohibit minecraft:unknown_fixture'),[400,'']);
 assert.deepEqual(await call('client',deny),[200,'minecraft:diamond prohibited in both directions.']);
}
if(process.env.WS_TEST_SNAPSHOT){
 const original=read('baseline','utf8');
 if(mode==='first'){
  assert.match(await invoke(inspect),/Offering: prohibited. Reward: prohibited/);
  const next=await refresh();assert.notEqual(next,original);write('updated',next);
  assert.equal(await invoke('recalculate'),`Recalculated saved inputs: ${original}. Historical only.`);
  await invoke('activate '+original,400);await activate(next);
  console.log('PASS immediate prohibition, stale policy refused, refreshed activation',next);
 }else if(mode==='rollback'){
  await invoke('activate '+read('updated','utf8'),400);await activate(original);
 }
 const expected=mode==='rollback'?original:read('updated','utf8');
 assert.equal(await invoke('recalculate'),`Recalculated saved inputs: ${expected}. Current.`);
}
const result=await call('client',inspect);assert.equal(result[0],200);assert.match(result[1],mode==='rollback'?/Offering: valued. Reward: valued/:/Offering: prohibited. Reward: prohibited/);console.log('PASS TLSv1.3',mode,result[1]);
