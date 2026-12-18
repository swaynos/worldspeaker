import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,realpath} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {openMemory} from '../player-memory.mjs';
const binding={serverId:'expiry-fixture',worldId:'fixture',characterId:'fixture',agentId:'fixture'};
const player='00000000-0000-4000-8000-000000000001',ttl=30*86400000;
async function fixture(t){
 const root=await realpath(await mkdtemp(join(tmpdir(),'ws-memory-expiry-')));let now=100;
 const removed=[];const remove=async epoch=>removed.push(epoch);let memory=await openMemory(root,30,binding,remove,()=>now);const leases=[];
 t.after(async()=>{for(const lease of leases)lease.release();memory?.close();await rm(root,{recursive:true,force:true});});
 return {now:value=>now=value,memory:()=>memory,removed,acquire:(id=player)=>{const lease=memory.acquire(id);leases.push(lease);return lease;},
  async reopen(){for(const lease of leases)lease.release();memory.close();memory=undefined;memory=await openMemory(root,30,binding,remove,()=>now);}};
}
test('an observed expired active epoch must not revive after the wall clock returns inside its lifetime',async t=>{
 const f=await fixture(t),lease=f.acquire();f.now(100+ttl);assert.equal(lease.valid(),false);f.now(101);
 assert.equal(lease.valid(),false,'observed expiry must permanently revoke this active memory epoch');
});
test('a rejected expired acquisition must not become an old-session admission after clock rollback',async t=>{
 const f=await fixture(t);f.acquire().release();f.now(100+ttl);assert.throws(()=>f.acquire(),/expired/i);f.now(101);
 assert.throws(()=>f.acquire(),/expired/i,'expiry rejection must persist until scoped cleanup establishes a fresh epoch');
});
test('observed expiry must stay revoked after the memory database is reopened',async t=>{
 const f=await fixture(t);f.acquire().release();f.now(100+ttl);assert.throws(()=>f.acquire(),/expired/i);await f.reopen();f.now(101);
 assert.throws(()=>f.acquire(),/expired/i,'a gateway restart must not erase an already observed expiry');
});

test('an observed backwards clock also permanently revokes the original epoch',async t=>{
 const f=await fixture(t),lease=f.acquire();f.now(99);assert.equal(lease.valid(),false);f.now(101);
 assert.equal(lease.valid(),false);lease.release();await f.memory().sweep();
 const fresh=f.acquire();assert.notEqual(fresh.epoch,lease.epoch);assert.equal(fresh.valid(),true);
});
test('cleanup admits a fresh epoch without reviving the old one or removing another player',async t=>{
 const f=await fixture(t),old=f.acquire();f.now(101);const other=f.acquire('00000000-0000-4000-8000-000000000002');
 f.now(100+ttl);assert.equal(old.valid(),false);assert.equal(other.valid(),true);f.now(102);
 old.release();await f.memory().sweep();assert.deepEqual(f.removed,[old.epoch]);
 const fresh=f.acquire();assert.notEqual(fresh.epoch,old.epoch);assert.equal(fresh.valid(),true);
 assert.equal(old.valid(),false);assert.equal(other.valid(),true);
});
test('request-scoped tools cannot regain access after observed memory expiry and clock rollback',async t=>{
 const {observationTools}=await import('../world-observation.mjs');
 const f=await fixture(t),lease=f.acquire(),sessionKey=lease.epoch,runId='fixture-run';
 const turn={player,agent:'fixture',peer:'fixture-peer',dimension:'minecraft:the_end',run:runId,live:()=>lease.valid()};
 const pending=new Map([[sessionKey,turn]]),ctx={sessionKey,runId,agentId:'fixture',requesterSenderId:player,
  nativeChannelId:'fixture-peer',messageChannel:'worldspeaker',agentAccountId:'default'};
 const tool=observationTools(pending,ctx).find(tool=>tool.name==='worldspeaker_dimension');
 f.now(100+ttl);await assert.rejects(tool.execute('expired',{}));f.now(101);
 await assert.rejects(tool.execute('clock-restored',{}));assert.equal(turn.observed,undefined);
});
