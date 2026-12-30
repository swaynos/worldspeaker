import {DatabaseSync} from 'node:sqlite';
import {constants,openSync,closeSync,lstatSync,realpathSync} from 'node:fs';
import {dirname,resolve} from 'node:path';
import {createHash,randomBytes} from 'node:crypto';
import {executionBinding} from './admission-binding.mjs';
import {receiptExecutionRecord} from './execution-receipt.mjs';
import {validateOperation} from './operation-catalogue.mjs';

const id=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
const snowflake=value=>typeof value==='string'&&/^[1-9]\d{16,19}$/.test(value);
const supported=new Set(['lifecycle.stop','lifecycle.start','lifecycle.restart','backup.create','backup.verify','backup.restore_isolated','world.save']);
export const maintenanceDigest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
export function maintenanceDelegation({prepared,origin,target,capabilityRevision,receiptDigest}){
  return {version:1,kind:'maintenance_delegation',origin,target,operation:prepared.operation,
    operationId:prepared.id,executionDigest:executionBinding(prepared),receiptDigest,capabilityRevision};
}

/** Durable service-owned jobs; no timers, workers or automatic recovery on open. */
export class MaintenanceJobs{
  #db;#binding;#target;#revision;#journal;#receipts;#clock;#time=0;#enabled;
  constructor({path,binding,target,capabilityRevision,journal,receipts,enabled=false,now=Date.now}){
    if(!id(capabilityRevision)||target?.server!=='VoiceSurvival'||typeof target.worldId!=='string'||
        !['guild','channel'].every(k=>snowflake(binding?.[k]))||
        !['agent','account'].every(k=>typeof binding?.[k]==='string'&&binding[k])||
        typeof enabled!=='boolean'||typeof now!=='function'||!journal||!receipts)throw Error('Invalid maintenance job binding');
    receipts.assertBinding(binding);
    this.#binding=Object.fromEntries(['agent','account','guild','channel'].map(k=>[k,binding[k]]));
    this.#target={server:target.server,worldId:target.worldId};this.#revision=capabilityRevision;
    this.#journal=journal;this.#receipts=receipts;this.#clock=now;this.#enabled=enabled;
    const parent=dirname(resolve(path)),dir=lstatSync(parent);
    if(!dir.isDirectory()||dir.isSymbolicLink()||realpathSync(parent)!==parent||dir.uid!==process.getuid()||(dir.mode&0o077))
      throw Error('Unsafe maintenance job directory');
    try{closeSync(openSync(path,constants.O_CREAT|constants.O_EXCL|constants.O_WRONLY,0o600))}
    catch(error){if(error.code!=='EEXIST')throw error}
    const file=lstatSync(path);
    if(!file.isFile()||file.isSymbolicLink()||file.uid!==process.getuid()||(file.mode&0o077)||file.nlink!==1)
      throw Error('Unsafe maintenance job store');
    this.#db=new DatabaseSync(path);
    try{
      this.#db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=0; BEGIN IMMEDIATE;
        CREATE TABLE IF NOT EXISTS maintenance_binding(singleton INTEGER PRIMARY KEY CHECK(singleton=1),body TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS maintenance_clock(singleton INTEGER PRIMARY KEY,at INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS maintenance_jobs(id TEXT PRIMARY KEY,delegation TEXT NOT NULL,digest TEXT NOT NULL,
          state TEXT NOT NULL,expires INTEGER NOT NULL,owner TEXT,result TEXT,reconciliation TEXT);
        CREATE TABLE IF NOT EXISTS maintenance_audit(sequence INTEGER PRIMARY KEY,job TEXT NOT NULL,state TEXT NOT NULL,at INTEGER NOT NULL);`);
      const scope=JSON.stringify({binding:this.#binding,target:this.#target});
      const previous=this.#db.prepare('SELECT body FROM maintenance_binding WHERE singleton=1').get();
      if(previous?.body!==undefined&&previous.body!==scope)throw Error('Maintenance job scope mismatch');
      if(!previous){
        if(Number(this.#db.prepare('SELECT count(*) n FROM maintenance_jobs').get().n))throw Error('Unbound maintenance jobs');
        this.#db.prepare('INSERT INTO maintenance_binding VALUES(1,?)').run(scope);
      }
      this.#db.exec('COMMIT');
    }catch(error){if(this.#db.isTransaction)this.#db.exec('ROLLBACK');this.#db.close();throw error}
  }
  #now(){
    const now=this.#clock();
    if(!Number.isSafeInteger(now)||now<0||now>Number.MAX_SAFE_INTEGER-300000)throw Error('Invalid maintenance clock');
    this.#db.prepare(`INSERT INTO maintenance_clock VALUES(1,?) ON CONFLICT(singleton) DO UPDATE SET at=MAX(at,excluded.at)`).run(now);
    this.#time=Number(this.#db.prepare('SELECT at FROM maintenance_clock WHERE singleton=1').get().at);
    return this.#time;
  }
  #tx(work){
    this.#now();this.#db.exec('BEGIN IMMEDIATE');
    try{const value=work();this.#db.exec('COMMIT');return value}
    catch(error){this.#db.exec('ROLLBACK');throw error}
  }
  #audit(job,state){this.#db.prepare('INSERT INTO maintenance_audit(job,state,at) VALUES(?,?,?)').run(job,state,this.#time)}
  #get(identity){
    if(!id(identity))throw Error('Invalid maintenance job identity');
    const row=this.#db.prepare('SELECT * FROM maintenance_jobs WHERE id=?').get(identity);
    if(!row)throw Error('Unknown maintenance job');
    const delegation=JSON.parse(row.delegation);
    if(maintenanceDigest(delegation)!==row.digest)throw Error('Maintenance delegation integrity unavailable');
    return {...row,delegation,result:row.result===null?null:JSON.parse(row.result),
      reconciliation:row.reconciliation===null?null:JSON.parse(row.reconciliation)};
  }
  #public(row){
    return {id:row.id,state:row.state,operation:row.delegation.operation,expires:row.expires,
      provenance:{kind:'confirmed_maintenance_delegation',event:row.delegation.origin.message},
      result:row.result,reconciliation:row.reconciliation};
  }
  #source(authority){
    const origin=authority?.origin;
    if(origin?.platform!=='discord'||origin.guild!==this.#binding.guild||origin.channel!==this.#binding.channel||
        !['guild','channel','sender','message'].every(k=>snowflake(origin[k]))||
        typeof authority.assertCurrent!=='function'||typeof authority.authorize!=='function')throw Error('Native maintenance authority unavailable');
    authority.assertCurrent();return Object.fromEntries(['platform','guild','channel','sender','message'].map(k=>[k,origin[k]]));
  }
  async #human(authority){
    const origin=this.#source(authority);await authority.authorize();
    if(JSON.stringify(this.#source(authority))!==JSON.stringify(origin))throw Error('Maintenance requester changed');
    return origin;
  }
  async submit(authority){
    if(!this.#enabled)throw Error('Maintenance jobs disabled');
    const origin=await this.#human(authority),receipt=this.#receipts.get(origin);
    if(receipt?.state!=='recorded')throw Error('Durable maintenance consent unavailable');
    const prepared=receiptExecutionRecord(receipt.result,{maintenance:true});
    if(!supported.has(prepared.operation)||JSON.stringify(prepared.parameters.precondition.target)!==JSON.stringify(this.#target))
      throw Error('Unsupported maintenance delegation');
    const plan=validateOperation(prepared.operation,prepared.parameters.arguments);
    const required={...prepared.origin,message:plan.requiresConfirmation?prepared.confirmationEvent:prepared.origin.message};
    if(!['platform','guild','channel','sender','message'].every(key=>required[key]===origin[key]))
      throw Error('Maintenance event mismatch');
    return this.#tx(()=>{
      this.#source(authority);
      const previous=this.#db.prepare('SELECT id FROM maintenance_jobs WHERE id=?').get(prepared.id);
      if(previous)return {...this.#public(this.#get(prepared.id)),duplicate:true};
      const current=this.#journal.get(prepared.id);
      if(current.state!==(plan.requiresConfirmation?'confirmed':'requested')||
          executionBinding(current)!==executionBinding(prepared))throw Error('Maintenance operation is no longer ready');
      const expires=Math.min(plan.requiresConfirmation?prepared.expires:this.#time+300000,this.#time+300000);
      if(!Number.isSafeInteger(expires)||expires<=this.#time)throw Error('Maintenance consent expired');
      if(Number(this.#db.prepare('SELECT count(*) n FROM maintenance_jobs').get().n)>=128)throw Error('Maintenance job capacity reached');
      const delegation=maintenanceDelegation({prepared,origin,target:this.#target,
        capabilityRevision:this.#revision,receiptDigest:receipt.id});
      const body=JSON.stringify(delegation),digest=maintenanceDigest(delegation);
      this.#db.prepare("INSERT INTO maintenance_jobs VALUES(?,?,?,'queued',?,NULL,NULL,NULL)").run(prepared.id,body,digest,expires);
      this.#audit(prepared.id,'queued');return {...this.#public(this.#get(prepared.id)),duplicate:false};
    });
  }
  async status(identity,authority){await this.#human(authority);return this.#public(this.#get(identity))}
  assertConversationScope(journal,target,binding){
    if(journal!==this.#journal||JSON.stringify(target)!==JSON.stringify(this.#target)||
        JSON.stringify(Object.fromEntries(['agent','account','guild','channel'].map(key=>[key,binding[key]])))!==JSON.stringify(this.#binding))
      throw Error('Maintenance conversation scope mismatch');
  }
  pendingRecords(origin){
    if(origin?.guild!==this.#binding.guild||origin.channel!==this.#binding.channel)throw Error('Maintenance origin unavailable');
    return this.#db.prepare(`SELECT id FROM maintenance_jobs WHERE state IN ('queued','claimed','admitted','cancel_requested')
      OR (state='unknown' AND reconciliation IS NULL) LIMIT 129`).all().map(({id:identity})=>{
      const row=this.#get(identity);
      return {namespace:'maintenance',id:identity,state:row.state,origin:row.delegation.origin,expires:row.expires};
    });
  }
  operationIds(){return this.#db.prepare('SELECT id FROM maintenance_jobs LIMIT 129').all().map(row=>row.id)}
  async cancel(identity,authority){
    const origin=await this.#human(authority);
    return this.#tx(()=>{
      const row=this.#get(identity);
      if(BigInt(origin.message)<=BigInt(row.delegation.origin.message))throw Error('Later cancellation event required');
      const next=['queued','claimed'].includes(row.state)?'cancelled':row.state==='admitted'?'cancel_requested':row.state;
      if(next!==row.state){
        this.#db.prepare('UPDATE maintenance_jobs SET state=? WHERE id=?').run(next,identity);this.#audit(identity,next);
      }
      return this.#public(this.#get(identity));
    });
  }
  claim(){
    if(!this.#enabled)return undefined;
    return this.#tx(()=>{
      if(Number(this.#db.prepare(`SELECT count(*) n FROM maintenance_jobs WHERE state IN ('claimed','admitted','cancel_requested')
        OR (state='unknown' AND reconciliation IS NULL)`).get().n))return undefined;
      for(const {id:identity} of this.#db.prepare("SELECT id FROM maintenance_jobs WHERE state='queued' AND expires<=?").all(this.#time)){
        this.#db.prepare("UPDATE maintenance_jobs SET state='failed',result=? WHERE id=?")
          .run(JSON.stringify({reason:'Queued consent expired; no execution'}),identity);this.#audit(identity,'failed');
      }
      const row=this.#db.prepare("SELECT id FROM maintenance_jobs WHERE state='queued' ORDER BY rowid LIMIT 1").get();
      if(!row)return undefined;
      const owner=randomBytes(32).toString('hex');
      this.#db.prepare("UPDATE maintenance_jobs SET state='claimed',owner=? WHERE id=?").run(owner,row.id);
      this.#audit(row.id,'claimed');return this.workerView(row.id,owner);
    });
  }
  workerView(identity,owner){
    const row=this.#get(identity);
    if(!id(owner)||row.owner!==owner)throw Error('Maintenance worker not owned');
    return {...row,owner};
  }
  assertCurrent(identity,owner){
    if(!this.#enabled)throw Error('Maintenance jobs disabled');
    const row=this.workerView(identity,owner);
    if(!['claimed','admitted'].includes(row.state)||row.delegation.capabilityRevision!==this.#revision||
        row.state==='claimed'&&this.#now()>=row.expires)throw Error('Maintenance delegation no longer current');
    const receipt=this.#receipts.get(row.delegation.origin),current=this.#journal.get(identity);
    if(receipt?.state!=='recorded'||receipt.id!==row.delegation.receiptDigest||
        executionBinding(receiptExecutionRecord(receipt.result,{maintenance:true}))!==row.delegation.executionDigest||
        executionBinding(current)!==row.delegation.executionDigest)throw Error('Maintenance receipt binding changed');
  }
  admit(identity,owner){
    return this.#tx(()=>{
      this.assertCurrent(identity,owner);
      if(this.#get(identity).state!=='claimed')throw Error('Maintenance already admitted');
      this.#db.prepare("UPDATE maintenance_jobs SET state='admitted' WHERE id=? AND owner=?").run(identity,owner);
      this.#audit(identity,'admitted');
    });
  }
  finish(identity,owner,record){
    return this.#tx(()=>{
      const row=this.workerView(identity,owner);
      if(row.state==='cancelled')return this.#public(row);
      if(!['claimed','admitted','cancel_requested'].includes(row.state))return this.#public(row);
      const state=row.state==='cancel_requested'||!record||record.state==='verified'&&row.state!=='admitted'||
          !['verified','failed','unknown'].includes(record.state)?
        'unknown':record.state;
      const result=record&&['verified','failed','unknown'].includes(record.state)?
        {operationState:record.state,result:record.result}:{reason:'Worker interrupted; reconcile without replay'};
      const body=JSON.stringify(result);
      if(Buffer.byteLength(body)>16384)throw Error('Maintenance result limit');
      this.#db.prepare('UPDATE maintenance_jobs SET state=?,result=? WHERE id=?').run(state,body,identity);
      this.#audit(identity,state);return this.#public(this.#get(identity));
    });
  }
  recoverInterrupted(assertPreviousStopped){
    if(typeof assertPreviousStopped!=='function'||assertPreviousStopped()!==true)
      throw Error('Native previous-worker quiescence required');
    return this.#tx(()=>{
      const rows=this.#db.prepare("SELECT id FROM maintenance_jobs WHERE state IN ('claimed','admitted','cancel_requested')").all();
      for(const row of rows){
        this.#db.prepare("UPDATE maintenance_jobs SET state='unknown',result=? WHERE id=?")
          .run(JSON.stringify({reason:'Previous worker stopped; effect uncertain; no replay'}),row.id);
        this.#audit(row.id,'unknown');
      }
      return rows.map(row=>row.id);
    });
  }
  reconcile(identity,observation,assertEffectsSettled){
    if(typeof assertEffectsSettled!=='function'||assertEffectsSettled()!==true)throw Error('Independent quiescence required');
    const body=JSON.stringify(observation);
    if(!body||Buffer.byteLength(body)>4096)throw Error('Reconciliation evidence limit');
    return this.#tx(()=>{
      if(this.#get(identity).state!=='unknown')throw Error('Only uncertain jobs need reconciliation');
      this.#db.prepare('UPDATE maintenance_jobs SET reconciliation=? WHERE id=?').run(body,identity);
      this.#audit(identity,'reconciled');return this.#public(this.#get(identity));
    });
  }
  close(){this.#db.close()}
}
