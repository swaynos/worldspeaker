import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,realpath,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {openMemory} from '../player-memory.mjs';
import {registerAdmin} from '../discord-admin.mjs';
const binding={serverId:'s',worldId:'w',characterId:'zeus',agentId:'zeus'};
async function directory(t){const root=await realpath(await mkdtemp(tmpdir()+'/ws-mem-'));t.after(()=>rm(root,{recursive:true,force:true}));return root}
test('restart, distinct players and worlds, expiry and failed deletion stay isolated',async t=>{
 const root=await directory(t);let now=0,fail=true;const removed=[];
 const start=(worldId='w')=>openMemory(root,1,{...binding,worldId},async epoch=>{if(fail)throw Error('offline');removed.push(epoch)},()=>now);
 let mem=await start();const a=mem.acquire('a'),b=mem.acquire('b');assert.notEqual(a.epoch,b.epoch);a.release();b.release();mem.close();
 mem=await start('other');const other=mem.acquire('a');assert.notEqual(other.epoch,a.epoch);other.release();mem.close();
 mem=await start();const again=mem.acquire('a');assert.equal(again.epoch,a.epoch);await assert.rejects(mem.forget('a'));assert.equal(again.valid(),false);again.release();await assert.rejects(mem.sweep());mem.close();
 mem=await start();assert.throws(()=>mem.acquire('a'));fail=false;await mem.sweep();assert.deepEqual(removed,[a.epoch]);const fresh=mem.acquire('a');assert.notEqual(fresh.epoch,a.epoch);fresh.release();const second=mem.acquire('b');assert.equal(second.epoch,b.epoch);now=86400000;assert.equal(second.valid(),false);second.release();await mem.sweep();assert.ok(removed.includes(b.epoch));assert.ok(!removed.includes(other.epoch));mem.close();
});
test('only a current human poster in the configured Discord channel can forget one player',async t=>{
 const root=await directory(t),mem=await openMemory(root,7,binding,async()=>{});const uuid='11111111-1111-4111-8111-111111111111';const lease=mem.acquire(uuid);lease.release();let cmd;
 const channel='123456789012345678';registerAdmin({config:{channels:{discord:{token:'fixture'}}},pluginConfig:{administration:{channel,account:'default'}},registerCommand:x=>cmd=x},p=>mem.forget(p));
 const ctx={channel:'discord',channelId:channel,from:`discord:channel:${channel}`,senderId:'223456789012345678',accountId:'default',isAuthorizedSender:true,args:`memory forget ${uuid}`};
 for(const patch of [{channel:'worldspeaker'},{channelId:'other'},{isAuthorizedSender:'true'},{messageThreadId:'other'},{accountId:'other'}])assert.equal((await cmd.handler({...ctx,...patch})).text,'Unavailable here.');
 const guild='323456789012345678';let permissions='1024';
 t.mock.method(globalThis,'fetch',async url=>Response.json(url.endsWith('/channels/'+channel)
   ? {id:channel,guild_id:guild,type:0,permission_overwrites:[]}
   : url.endsWith('/guilds/'+guild)?{id:guild,roles:[{id:guild,permissions}]}:{user:{id:ctx.senderId},roles:[]}));
 assert.match((await cmd.handler(ctx)).text,/Posting permission unavailable/);
 permissions='3072';
 // SDK sender-list membership is not a second posting-rights policy.
 for(const isAuthorizedSender of [false,true]){
  mem.acquire(uuid).release();
  assert.match((await cmd.handler({...ctx,isAuthorizedSender})).text,/Active player session removed/);
  assert.match((await cmd.handler({...ctx,isAuthorizedSender})).text,/No managed/);
 }
 permissions='1024';
 for(const isAuthorizedSender of [false,true])assert.match((await cmd.handler({...ctx,isAuthorizedSender})).text,/Posting permission unavailable/);
 mem.close();
});

test('revoking one simultaneous lease invalidates its tools without disrupting the other player',async t=>{
 const {observationTools}=await import('../world-observation.mjs');
 const root=await directory(t),removed=[],mem=await openMemory(root,7,binding,async epoch=>removed.push(epoch));
 t.after(()=>mem.close());
 const pending=new Map();
 function enter(player,dimension){
  const lease=mem.acquire(player),sessionKey=lease.epoch,runId='run-'+sessionKey;
  const turn={player,agent:'zeus',peer:sessionKey,dimension,run:runId,live:()=>lease.valid()};
  pending.set(sessionKey,turn);
  const ctx={sessionKey,agentId:'zeus',requesterSenderId:player,nativeChannelId:sessionKey,messageChannel:'worldspeaker',agentAccountId:'default',runId};
  return {lease,tool:observationTools(pending,ctx)[1]};
 }
 const a=enter('alice','minecraft:the_end'),b=enter('bob','minecraft:overworld');
 assert.equal(pending.size,2);
 await assert.rejects(mem.forget('alice'));
 const [first,second]=await Promise.allSettled([a.tool.execute('a',{}),b.tool.execute('b',{})]);
 assert.equal(first.status,'rejected');assert.equal(second.status,'fulfilled');
 assert.equal(second.value.details.dimension,'minecraft:overworld');
 a.lease.release();await mem.sweep();assert.deepEqual(removed,[a.lease.epoch]);
 const fresh=enter('alice','minecraft:the_nether');assert.notEqual(fresh.lease.epoch,a.lease.epoch);
 await assert.rejects(a.tool.execute('stale',{}));assert.equal(b.lease.valid(),true);
 fresh.lease.release();b.lease.release();
});
