import {DatabaseSync} from 'node:sqlite';
import {constants,openSync,closeSync,lstatSync,realpathSync} from 'node:fs';
import {dirname,resolve} from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {confirmationTextMatches} from './conversation-selection.mjs';

const snowflake=value=>typeof value==='string'&&/^[1-9]\d{16,19}$/.test(value);
const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
function canonical(value,depth=0){
  if(depth>8)throw Error('Operation nesting limit');
  if(value===null||typeof value==='string'||typeof value==='boolean')return value;
  if(typeof value==='number'&&Number.isFinite(value))return value;
  if(Array.isArray(value))return value.map(x=>canonical(x,depth+1));
  if(value&&Object.getPrototypeOf(value)===Object.prototype)
    return Object.fromEntries(Object.keys(value).sort().map(k=>[k,canonical(value[k],depth+1)]));
  throw Error('Invalid operation value');
}

/**
 * Durable state machine only: this does not authorize or execute operations.
 * Origin, slots and confirmation text must come from the trusted ingress adapter,
 * not model-selected tool arguments. All final effects still require live policy.
 */
export class AdministrativeJournal{
  #db;
  #clock;
  #time=0;
  #now(){return this.#time}
  constructor(path,{now=Date.now}={}){
    const parent=dirname(resolve(path)),dir=lstatSync(parent);
    if(!dir.isDirectory()||dir.isSymbolicLink()||realpathSync(parent)!==parent||
        dir.uid!==process.getuid()||(dir.mode&0o077))throw Error('Unsafe administration journal directory');
    try{closeSync(openSync(path,constants.O_CREAT|constants.O_EXCL|constants.O_WRONLY,0o600))}
    catch(error){if(error.code!=='EEXIST')throw error}
    const file=lstatSync(path);
    if(!file.isFile()||file.isSymbolicLink()||file.uid!==process.getuid()||(file.mode&0o077)||file.nlink!==1)
      throw Error('Unsafe administration journal');
    this.#clock=now;
    this.#db=new DatabaseSync(path);
    this.#db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=0;
      CREATE TABLE IF NOT EXISTS operations(
        id TEXT PRIMARY KEY, origin TEXT NOT NULL, operation TEXT NOT NULL, parameters TEXT NOT NULL,
        digest TEXT NOT NULL, state TEXT NOT NULL, confirmation TEXT, expires INTEGER,
        confirmation_event TEXT, result TEXT, created INTEGER NOT NULL, updated INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS transitions(
        sequence INTEGER PRIMARY KEY, operation_id TEXT NOT NULL, state TEXT NOT NULL, at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS clock_observations(singleton INTEGER PRIMARY KEY CHECK(singleton=1), at INTEGER NOT NULL);`);
  }
  #transaction(work){
    const observed=this.#clock();
    if(!Number.isSafeInteger(observed)||observed<0||observed>Number.MAX_SAFE_INTEGER-3600000)
      throw Error('Invalid administration clock');
    // Persist the high-water mark outside the operation transaction: a rejected
    // expired confirmation must remain expired after clock rollback or restart.
    this.#db.prepare(`INSERT INTO clock_observations(singleton,at) VALUES(1,?)
      ON CONFLICT(singleton) DO UPDATE SET at=MAX(at,excluded.at)`).run(observed);
    this.#time=Number(this.#db.prepare('SELECT at FROM clock_observations WHERE singleton=1').get().at);
    this.#db.exec('BEGIN IMMEDIATE');
    try{const result=work();this.#db.exec('COMMIT');return result}
    catch(error){this.#db.exec('ROLLBACK');throw error}
  }
  #row(id){
    const row=this.#db.prepare('SELECT * FROM operations WHERE id=?').get(id);
    if(!row)throw Error('Unknown administrative operation');
    return row;
  }
  #actor(origin){
    if(!origin||origin.platform!=='discord'||!['guild','channel','sender','message'].every(k=>snowflake(origin[k])))
      throw Error('Authenticated Discord origin required');
    return {platform:'discord',guild:origin.guild,channel:origin.channel,sender:origin.sender,message:origin.message};
  }
  #record(id,state){
    this.#db.prepare('INSERT INTO transitions(operation_id,state,at) VALUES(?,?,?)').run(id,state,this.#now());
  }
  get(id){
    const row=this.#row(id);
    return {id:row.id,origin:JSON.parse(row.origin),operation:row.operation,parameters:JSON.parse(row.parameters),
      digest:row.digest,state:row.state,confirmation:row.confirmation,expires:row.expires,
      confirmationEvent:row.confirmation_event,
      result:row.result===null?null:JSON.parse(row.result)};
  }
  assertOperationLaneAvailable(operation){
    if(typeof operation!=='string'||!/^[a-z][a-z0-9_.]{0,63}$/.test(operation))
      throw Error('Invalid administration operation lane');
    if(this.#db.prepare(`SELECT 1 FROM operations WHERE operation=? AND state IN ('executing','unknown') LIMIT 1`).get(operation))
      throw Error('Unreconciled administrative outcome blocks operation lane');
  }
  find(origin,slot){
    const actor=this.#actor(origin);
    if(!Number.isSafeInteger(slot)||slot<0||slot>31)throw Error('Invalid administrative operation slot');
    const id=hash([actor,slot]);
    return this.#db.prepare('SELECT id FROM operations WHERE id=?').get(id)?this.get(id):undefined;
  }
  pendingRecords(origin){
    const actor=this.#actor(origin);
    const rows=this.#db.prepare(`SELECT id FROM operations WHERE state IN ('requested','awaiting_confirmation','confirmed')
      AND json_extract(origin,'$.guild')=? AND json_extract(origin,'$.channel')=?
      AND json_extract(origin,'$.sender')=? LIMIT 257`).all(actor.guild,actor.channel,actor.sender);
    if(rows.length>256)throw Error('Pending administration capacity exceeded');
    return rows.map(({id})=>{
      const {origin,state,expires}=this.get(id);return {namespace:'operation',id,origin,state,expires};
    });
  }
  prepare(origin,slot,operation,parameters){
    const actor=this.#actor(origin);
    if(!Number.isSafeInteger(slot)||slot<0||slot>31||typeof operation!=='string'||
        !/^[a-z][a-z0-9_.]{0,63}$/.test(operation))throw Error('Invalid administrative operation');
    const body=JSON.stringify(canonical(parameters));
    if(Buffer.byteLength(body)>4096)throw Error('Operation size limit');
    const id=hash([actor,slot]),digest=hash([operation,body]);
    return this.#transaction(()=>{
      const previous=this.#db.prepare('SELECT digest FROM operations WHERE id=?').get(id);
      if(previous){
        if(previous.digest!==digest)throw Error('Discord operation already bound to different arguments');
        return {...this.get(id),duplicate:true};
      }
      const at=this.#now();
      this.#db.prepare(`INSERT INTO operations(id,origin,operation,parameters,digest,state,created,updated)
        VALUES(?,?,?,?,?,'requested',?,?)`).run(id,JSON.stringify(actor),operation,body,digest,at,at);
      this.#record(id,'requested');
      return {...this.get(id),duplicate:false};
    });
  }
  requestConfirmation(id,ttlMillis){
    if(!Number.isSafeInteger(ttlMillis)||ttlMillis<=0||ttlMillis>3600000)throw Error('Invalid confirmation lifetime');
    return this.#transaction(()=>{
      const row=this.#row(id);
      if(row.state!=='requested')throw Error('Operation not awaiting a confirmation proposal');
      this.#db.prepare(`UPDATE operations SET state='awaiting_confirmation',confirmation=?,expires=?,updated=? WHERE id=?`)
        .run(randomUUID(),this.#now()+ttlMillis,this.#now(),id);
      this.#record(id,'awaiting_confirmation');
      return this.get(id);
    });
  }
  confirm(id,origin,trustedMessageText){
    const actor=this.#actor(origin);
    return this.#transaction(()=>{
      const row=this.#row(id),original=JSON.parse(row.origin);
      if(row.state!=='awaiting_confirmation'||row.expires<=this.#now()||
          actor.guild!==original.guild||actor.channel!==original.channel||actor.sender!==original.sender||
          BigInt(actor.message)<=BigInt(original.message)||
          !confirmationTextMatches(trustedMessageText,'operation',id))
        throw Error('Confirmation unavailable');
      this.#db.prepare(`UPDATE operations SET state='confirmed',confirmation_event=?,updated=? WHERE id=?`)
        .run(actor.message,this.#now(),id);
      this.#record(id,'confirmed');
      return this.get(id);
    });
  }
  cancel(id,origin){
    const actor=this.#actor(origin);
    return this.#transaction(()=>{
      const row=this.#row(id),original=JSON.parse(row.origin);
      if(!['requested','awaiting_confirmation','confirmed','scheduled'].includes(row.state)||
          actor.sender!==original.sender||actor.channel!==original.channel||actor.guild!==original.guild||
          BigInt(actor.message)<=BigInt(original.message))throw Error('Cancellation unavailable');
      this.#db.prepare(`UPDATE operations SET state='cancelled',updated=? WHERE id=?`).run(this.#now(),id);
      this.#record(id,'cancelled');
      return this.get(id);
    });
  }
  begin(id,{requiresConfirmation}){
    if(typeof requiresConfirmation!=='boolean')throw Error('Explicit confirmation policy required');
    return this.#transaction(()=>{
      const row=this.#row(id);
      if(row.state!==(requiresConfirmation?'confirmed':'requested')||
          requiresConfirmation&&row.expires<=this.#now())throw Error('Operation not eligible for execution');
      this.#db.prepare(`UPDATE operations SET state='executing',updated=? WHERE id=?`).run(this.#now(),id);
      this.#record(id,'executing');
      return this.get(id);
    });
  }
  finish(id,state,result){
    if(!['verified','failed','unknown'].includes(state))throw Error('Invalid terminal state');
    const body=JSON.stringify(canonical(result));
    if(Buffer.byteLength(body)>16384)throw Error('Result size limit');
    return this.#transaction(()=>{
      if(this.#row(id).state!=='executing')throw Error('Operation not executing');
      this.#db.prepare('UPDATE operations SET state=?,result=?,updated=? WHERE id=?')
        .run(state,body,this.#now(),id);
      this.#record(id,state);
      return this.get(id);
    });
  }
  failBeforeExecution(id,result){
    const body=JSON.stringify(canonical(result));
    if(Buffer.byteLength(body)>16384)throw Error('Result size limit');
    return this.#transaction(()=>{
      if(!['requested','confirmed'].includes(this.#row(id).state))throw Error('Operation already dispatched or inactive');
      this.#db.prepare("UPDATE operations SET state='failed',result=?,updated=? WHERE id=?")
        .run(body,this.#now(),id);
      this.#record(id,'failed');
      return this.get(id);
    });
  }
  recoverInterrupted(){
    // Call only after the service owns the execution lease and old workers are
    // known stopped. Another process opening the database must not imply a crash.
    return this.#transaction(()=>{
      const rows=this.#db.prepare("SELECT id FROM operations WHERE state='executing'").all();
      for(const {id} of rows){
        this.#db.prepare("UPDATE operations SET state='unknown',updated=? WHERE id=?").run(this.#now(),id);
        this.#record(id,'unknown');
      }
      return rows.map(({id})=>this.get(id));
    });
  }
  close(){this.#db.close()}
}
