import {DatabaseSync} from 'node:sqlite';
import {constants,openSync,closeSync,lstatSync,realpathSync} from 'node:fs';
import {dirname,resolve} from 'node:path';
import {createHash,randomBytes} from 'node:crypto';
import {performance} from 'node:perf_hooks';
import {currentPoster} from '../discord-admin.mjs';
import {validateOperation} from './operation-catalogue.mjs';
import {confirmationTextMatches} from './conversation-selection.mjs';

const supported=new Set(['world.time.set','world.weather.set','world.gamerule.set']);
const snowflake=v=>typeof v==='string'&&/^[1-9]\d{16,19}$/.test(v);
const id=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
function canonical(v,depth=0){
  if(depth>8)throw Error('Schedule nesting limit');
  if(v===null||typeof v==='string'||typeof v==='boolean'||typeof v==='number'&&Number.isFinite(v))return v;
  if(Array.isArray(v))return v.map(x=>canonical(x,depth+1));
  if(!v||Object.getPrototypeOf(v)!==Object.prototype)throw Error('Invalid schedule value');
  const result={};
  for(const key of Reflect.ownKeys(v).sort()){
    const d=Object.getOwnPropertyDescriptor(v,key);
    if(typeof key!=='string'||['__proto__','constructor','prototype'].includes(key)||!d.enumerable||!Object.hasOwn(d,'value'))
      throw Error('Invalid schedule value');
    result[key]=canonical(d.value,depth+1);
  }
  return result;
}
const digest=v=>createHash('sha256').update(JSON.stringify(canonical(v))).digest('hex');
function exact(v,keys){
  if(!v||Object.keys(v).sort().join(',')!==[...keys].sort().join(','))throw Error('Invalid schedule fields');
}
async function bounded(work,signal){
  if(signal.aborted)throw Error('Scheduled occurrence cancelled');
  return new Promise((resolve,reject)=>{
    const cancel=()=>reject(Error('Scheduled occurrence cancelled'));
    signal.addEventListener('abort',cancel,{once:true});
    Promise.resolve().then(()=>{if(signal.aborted)throw Error('Cancelled');return work()})
      .then(resolve,reject).finally(()=>signal.removeEventListener('abort',cancel));
  });
}

/**
 * Private durable delegations; no timers are started by construction.
 * Creation/confirmation require live native authority. Occurrences use their
 * own namespace and fresh requester permission, never fabricated Discord IDs.
 */
export class AdministrativeScheduler{
  #db;#binding;#target;#handlers;#getDiscord;#clock;#time=0;#enabled;#lateness;#timeout;
  #capabilityRevision;
  #owner=randomBytes(16).toString('hex');#busy=false;#active=new Map();
  constructor({path,binding,target,handlers,getDiscord,capabilityRevision,now=Date.now,enabled=false,latenessMillis=5000,timeoutMillis=10000}){
    if(!snowflake(binding?.guild)||!snowflake(binding?.channel)||typeof binding.account!=='string'||!binding.account||
        typeof binding.agent!=='string'||!binding.agent||
        target?.server!=='VoiceSurvival'||typeof target.worldId!=='string'||
        !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(target.worldId)||
        typeof getDiscord!=='function'||!id(capabilityRevision)||typeof now!=='function'||typeof enabled!=='boolean'||
        !Number.isSafeInteger(latenessMillis)||latenessMillis<1||latenessMillis>60000||
        !Number.isSafeInteger(timeoutMillis)||timeoutMillis<1||timeoutMillis>60000)throw Error('Invalid scheduler binding');
    const directory=dirname(resolve(path)),dir=lstatSync(directory);
    if(!dir.isDirectory()||dir.isSymbolicLink()||realpathSync(directory)!==directory||
        dir.uid!==process.getuid()||(dir.mode&0o077))throw Error('Unsafe schedule directory');
    try{closeSync(openSync(path,constants.O_CREAT|constants.O_EXCL|constants.O_WRONLY,0o600))}
    catch(error){if(error.code!=='EEXIST')throw error}
    const file=lstatSync(path);
    if(!file.isFile()||file.isSymbolicLink()||file.uid!==process.getuid()||(file.mode&0o077)||file.nlink!==1)
      throw Error('Unsafe schedule store');
    this.#binding=Object.freeze(Object.fromEntries(['guild','channel','account','agent'].map(k=>[k,binding[k]])));
    this.#target=canonical(target);
    for(const [operation,handler] of Object.entries(handlers??{})){
      if(!supported.has(operation)||!['capture','apply','verify'].every(k=>typeof handler[k]==='function'))
        throw Error('Unsupported scheduled handler');
    }
    this.#handlers=Object.fromEntries(Object.entries(handlers??{}).map(([operation,handler])=>[operation,Object.freeze({
      capture:handler.capture.bind(handler),apply:handler.apply.bind(handler),verify:handler.verify.bind(handler)
    })]));
    this.#getDiscord=getDiscord;this.#clock=now;this.#enabled=enabled;this.#lateness=latenessMillis;this.#timeout=timeoutMillis;
    this.#capabilityRevision=capabilityRevision;
    this.#db=new DatabaseSync(path);
    try{
      this.#db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=0;
      BEGIN IMMEDIATE;
      CREATE TABLE IF NOT EXISTS schedule_binding(singleton INTEGER PRIMARY KEY CHECK(singleton=1),body TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS schedule_clock(singleton INTEGER PRIMARY KEY, at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS schedules(id TEXT PRIMARY KEY, origin TEXT NOT NULL, body TEXT NOT NULL,
        digest TEXT NOT NULL, state TEXT NOT NULL, confirmation_event TEXT, expires INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS occurrences(id TEXT PRIMARY KEY,schedule_id TEXT NOT NULL,due_at INTEGER NOT NULL,
        state TEXT NOT NULL,owner TEXT,result TEXT,UNIQUE(schedule_id,due_at));
      CREATE TABLE IF NOT EXISTS schedule_audit(sequence INTEGER PRIMARY KEY,identity TEXT NOT NULL,
        state TEXT NOT NULL,at INTEGER NOT NULL,actor TEXT);`);
      const expected=JSON.stringify(canonical({version:1,binding:this.#binding,target:this.#target}));
      const stored=this.#db.prepare('SELECT body FROM schedule_binding WHERE singleton=1').get();
      if(stored){
        if(stored.body!==expected)throw Error('Schedule store binding mismatch');
      }else{
        // Never adopt an existing delegation/clock/audit under new authority.
        // Pre-binding stores require explicit reconciliation, not migration.
        const used=this.#db.prepare(`SELECT (SELECT count(*) FROM schedules)+(SELECT count(*) FROM occurrences)+
          (SELECT count(*) FROM schedule_audit)+(SELECT count(*) FROM schedule_clock) count`).get().count;
        if(Number(used)!==0)throw Error('Unbound schedule store requires owner reconciliation');
        this.#db.prepare('INSERT INTO schedule_binding VALUES(1,?)').run(expected);
      }
      this.#db.exec('COMMIT');
    }catch(error){
      if(this.#db.isTransaction)this.#db.exec('ROLLBACK');
      this.#db.close();throw error;
    }
  }
  #now(){
    const at=this.#clock();
    if(!Number.isSafeInteger(at)||at<0||at>Number.MAX_SAFE_INTEGER-31622400000)throw Error('Invalid schedule clock');
    this.#db.prepare(`INSERT INTO schedule_clock(singleton,at) VALUES(1,?)
      ON CONFLICT(singleton) DO UPDATE SET at=MAX(at,excluded.at)`).run(at);
    this.#time=Number(this.#db.prepare('SELECT at FROM schedule_clock WHERE singleton=1').get().at);
    return this.#time;
  }
  #tx(work){
    this.#now();this.#db.exec('BEGIN IMMEDIATE');
    try{const result=work();this.#db.exec('COMMIT');return result}
    catch(error){this.#db.exec('ROLLBACK');throw error}
  }
  #audit(identity,state,actor){
    this.#db.prepare('INSERT INTO schedule_audit(identity,state,at,actor) VALUES(?,?,?,?)')
      .run(identity,state,this.#time,actor?JSON.stringify(actor):null);
  }
  #schedule(scheduleId){
    if(!id(scheduleId))throw Error('Invalid schedule identity');
    const row=this.#db.prepare('SELECT * FROM schedules WHERE id=?').get(scheduleId);
    if(!row)throw Error('Unknown schedule');
    const body=JSON.parse(row.body);
    if(digest(body)!==row.digest||digest(body.target)!==digest(this.#target)||
        digest(body.binding)!==digest(this.#binding)||!id(body.capabilityRevision))
      throw Error('Schedule integrity unavailable');
    const origin=JSON.parse(row.origin);
    if(digest(['scheduled_delegation',this.#target,origin,0])!==row.id||
        origin.platform!=='discord'||origin.guild!==this.#binding.guild||origin.channel!==this.#binding.channel)
      throw Error('Delegation origin integrity unavailable');
    body.parameters=validateOperation(body.operation,body.parameters).parameters;
    return {...row,origin,body:Object.freeze(body)};
  }
  #origin(authority){
    const origin=authority?.origin;
    if(!origin||origin.platform!=='discord'||origin.guild!==this.#binding.guild||origin.channel!==this.#binding.channel||
        !['guild','channel','sender','message'].every(k=>snowflake(origin[k]))||
        typeof authority.authorize!=='function'||typeof authority.assertCurrent!=='function')throw Error('Native schedule authority unavailable');
    authority.assertCurrent();
    return Object.freeze(Object.fromEntries(['platform','guild','channel','sender','message'].map(k=>[k,origin[k]])));
  }
  #sameHuman(authority,origin){
    if(digest(this.#origin(authority))!==digest(origin))throw Error('Native schedule requester changed');
  }
  async #human(authority){const origin=this.#origin(authority);await authority.authorize();this.#sameHuman(authority,origin);return origin}
  async propose(input,authority){
    exact(input,['operation','parameters','timing']);
    const origin=await this.#human(authority),plan=validateOperation(input.operation,input.parameters);
    if(!supported.has(plan.operation)||!this.#handlers[plan.operation])throw Error('Scheduled operation unavailable');
    const timing=canonical(input.timing);
    exact(timing,['startAt','repeatEveryMillis','maxOccurrences']);
    const body=canonical({target:this.#target,binding:this.#binding,capabilityRevision:this.#capabilityRevision,
      operation:plan.operation,parameters:plan.parameters,timing});
    const scheduleId=digest(['scheduled_delegation',this.#target,origin,0]);
    if(this.#db.prepare('SELECT id FROM schedules WHERE id=?').get(scheduleId)){
      this.#sameHuman(authority,origin);
      const row=this.#schedule(scheduleId);
      if(row.digest!==digest(body))throw Error('Native schedule event already bound');
      return {schedule:row,duplicate:true};
    }
    const signal=AbortSignal.timeout(this.#timeout);
    const captured=await bounded(()=>this.#handlers[plan.operation].capture(plan.parameters,{
      target:this.#target,signal,assertCurrent:()=>this.#sameHuman(authority,origin)}),signal);
    this.#sameHuman(authority,origin);
    if(digest(captured?.target)!==digest(this.#target))throw Error('Scheduled capture target mismatch');
    const {startAt,repeatEveryMillis,maxOccurrences}=timing,now=this.#now();
    if(!Number.isSafeInteger(startAt)||startAt<=now||!Number.isSafeInteger(repeatEveryMillis)||
        !Number.isSafeInteger(maxOccurrences)||maxOccurrences<1||maxOccurrences>366||
        (maxOccurrences===1?repeatEveryMillis!==0:repeatEveryMillis<60000||repeatEveryMillis>604800000)||
        startAt+(maxOccurrences-1)*repeatEveryMillis>now+31536000000)throw Error('Invalid explicit UTC schedule');
    return this.#tx(()=>{
      this.#sameHuman(authority,origin);
      const previous=this.#db.prepare('SELECT id FROM schedules WHERE id=?').get(scheduleId);
      if(previous){
        const row=this.#schedule(scheduleId);
        if(row.digest!==digest(body))throw Error('Native schedule event already bound');
        return {schedule:row,duplicate:true};
      }
      if(Number(this.#db.prepare('SELECT count(*) count FROM schedules').get().count)>=256)throw Error('Schedule store capacity reached');
      this.#db.prepare('INSERT INTO schedules VALUES(?,?,?,?,?,?,?)')
        .run(scheduleId,JSON.stringify(origin),JSON.stringify(body),digest(body),'awaiting_confirmation',null,this.#time+300000);
      this.#audit(scheduleId,'awaiting_confirmation',origin);
      return {schedule:this.#schedule(scheduleId),duplicate:false};
    });
  }
  async confirm(scheduleId,nativeText,authority){
    const origin=await this.#human(authority);
    return this.#tx(()=>{
      this.#sameHuman(authority,origin);
      const row=this.#schedule(scheduleId);
      const explicit=typeof nativeText==='string'&&
        [ 'confirm '+scheduleId,'confirm schedule '+scheduleId ].includes(nativeText.trim().toLowerCase());
      if(!['guild','channel','sender'].every(k=>row.origin[k]===origin[k])||BigInt(origin.message)<=BigInt(row.origin.message)||
          !confirmationTextMatches(nativeText,'schedule',scheduleId))throw Error('Schedule confirmation unavailable');
      if(row.state!=='awaiting_confirmation'&&row.confirmation_event===origin.message)return {...row,duplicate:true};
      const pending=Number(this.#db.prepare(`SELECT count(*) count FROM schedules WHERE state='awaiting_confirmation'
        AND expires>? AND json_extract(origin,'$.sender')=? AND json_extract(origin,'$.guild')=?
        AND json_extract(origin,'$.channel')=? AND json_extract(body,'$.target.worldId')=?`)
        .get(this.#time,origin.sender,origin.guild,origin.channel,this.#target.worldId).count);
      if(row.state!=='awaiting_confirmation'||row.expires<=this.#time||row.body.timing.startAt<=this.#time||
          (!explicit&&pending!==1))
        throw Error('Expired or ambiguous schedule confirmation');
      this.#db.prepare("UPDATE schedules SET state='active',confirmation_event=? WHERE id=?").run(origin.message,scheduleId);
      const {startAt,repeatEveryMillis,maxOccurrences}=row.body.timing;
      for(let i=0;i<maxOccurrences;i++){
        const due=startAt+i*repeatEveryMillis,occurrenceId=digest(['scheduled_occurrence',scheduleId,due]);
        this.#db.prepare('INSERT INTO occurrences VALUES(?,?,?,?,?,?)').run(occurrenceId,scheduleId,due,'pending',null,null);
      }
      this.#audit(scheduleId,'active',origin);return this.#schedule(scheduleId);
    });
  }
  async cancel(scheduleId,authority){
    const actor=await this.#human(authority);
    return this.#tx(()=>{
      this.#sameHuman(authority,actor);
      const row=this.#schedule(scheduleId);
      if(['cancelled','completed'].includes(row.state))return row;
      this.#db.prepare("UPDATE schedules SET state='cancelled' WHERE id=?").run(scheduleId);
      const pending=this.#db.prepare("SELECT id FROM occurrences WHERE schedule_id=? AND state IN ('pending','running')").all(scheduleId);
      for(const {id:occurrenceId} of pending){
        this.#db.prepare("UPDATE occurrences SET state='cancelled' WHERE id=?").run(occurrenceId);
        this.#audit(occurrenceId,'cancelled',actor);
        this.#active.get(occurrenceId)?.abort();
      }
      for(const {id:occurrenceId} of this.#db.prepare("SELECT id FROM occurrences WHERE schedule_id=? AND state='admitted'").all(scheduleId))
        this.#active.get(occurrenceId)?.abort();
      this.#audit(scheduleId,'cancelled',actor);return this.#schedule(scheduleId);
    });
  }
  async status(scheduleId,authority){
    await this.#human(authority);
    return {schedule:this.#schedule(scheduleId),
      occurrences:this.#db.prepare('SELECT id,due_at,state,result FROM occurrences WHERE schedule_id=? ORDER BY due_at').all(scheduleId)};
  }
  pendingRecords(origin,{includeCancellable=false}={}){
    if(origin?.platform!=='discord'||origin.guild!==this.#binding.guild||origin.channel!==this.#binding.channel||
        !snowflake(origin.sender)||!snowflake(origin.message))throw Error('Native schedule authority unavailable');
    const rows=this.#db.prepare(`SELECT id FROM schedules WHERE state IN ('awaiting_confirmation','active','paused')
      ${includeCancellable?'':"AND json_extract(origin,'$.sender')=?"} LIMIT 257`)
      .all(...(includeCancellable?[]:[origin.sender]));
    if(rows.length>256)throw Error('Pending schedule capacity exceeded');
    return rows.map(({id})=>{
      const row=this.#schedule(id);
      return {namespace:'schedule',id,origin:row.origin,state:row.state,
        expires:Math.min(row.expires,row.body.timing.startAt)};
    });
  }
  assertBinding(binding){
    if(digest(Object.fromEntries(['guild','channel','account','agent'].map(k=>[k,binding?.[k]])))!==digest(this.#binding))
      throw Error('Schedule store binding mismatch');
    return structuredClone(this.#target);
  }
  #complete(scheduleId){
    const remaining=Number(this.#db.prepare("SELECT count(*) count FROM occurrences WHERE schedule_id=? AND state IN ('pending','running','admitted')")
      .get(scheduleId).count);
    if(!remaining&&this.#db.prepare("UPDATE schedules SET state='completed' WHERE id=? AND state='active'").run(scheduleId).changes)
      this.#audit(scheduleId,'completed');
  }
  #claim(){
    return this.#tx(()=>{
      const missed=this.#db.prepare(`SELECT o.id,o.schedule_id FROM occurrences o JOIN schedules s ON s.id=o.schedule_id
        WHERE s.state='active' AND o.state='pending' AND o.due_at<? ORDER BY o.due_at LIMIT 32`).all(this.#time-this.#lateness);
      for(const row of missed){
        this.#db.prepare("UPDATE occurrences SET state='missed' WHERE id=?").run(row.id);
        this.#audit(row.id,'missed');this.#complete(row.schedule_id);
      }
      const next=this.#db.prepare(`SELECT o.* FROM occurrences o JOIN schedules s ON s.id=o.schedule_id
        WHERE s.state='active' AND o.state='pending' AND o.due_at<=?
        AND NOT EXISTS(SELECT 1 FROM occurrences x WHERE x.schedule_id=o.schedule_id AND x.state IN ('running','admitted'))
        ORDER BY o.due_at LIMIT 1`).get(this.#time);
      if(next){
        this.#db.prepare("UPDATE occurrences SET state='running',owner=? WHERE id=? AND state='pending'").run(this.#owner,next.id);
        this.#audit(next.id,'running');next.state='running';next.owner=this.#owner;
      }
      return {missed:missed.map(r=>({id:r.id,state:'missed'})),next};
    });
  }
  #finish(occurrence,state,result){
    return this.#tx(()=>{
      const current=this.#db.prepare('SELECT state,owner FROM occurrences WHERE id=?').get(occurrence.id);
      if(current.state==='cancelled'||current.owner!==this.#owner||!['running','admitted'].includes(current.state))
        return {id:occurrence.id,state:current.state};
      this.#db.prepare('UPDATE occurrences SET state=?,result=? WHERE id=? AND owner=?')
        .run(state,JSON.stringify(result),occurrence.id,this.#owner);
      if(['unknown','denied','failed'].includes(state)&&
          this.#db.prepare("UPDATE schedules SET state='paused' WHERE id=? AND state='active'").run(occurrence.schedule_id).changes)
        this.#audit(occurrence.schedule_id,'paused');
      this.#audit(occurrence.id,state);this.#complete(occurrence.schedule_id);
      return {id:occurrence.id,state,result};
    });
  }
  async #run(occurrence){
    const schedule=this.#schedule(occurrence.schedule_id),handler=this.#handlers[schedule.body.operation];
    const controller=new AbortController(),signal=AbortSignal.any([controller.signal,AbortSignal.timeout(this.#timeout)]);
    this.#active.set(occurrence.id,controller);
    let admitted=false,applying=false,committed=false,lease=0,issued=0,leaseStart=0;
    const leaseCurrent=()=>Date.now()>=issued&&Date.now()<lease&&performance.now()-leaseStart<1000;
    const guard=()=>{
      if(signal.aborted||this.#schedule(schedule.id).state!=='active'||
          this.#schedule(schedule.id).digest!==schedule.digest)throw Error('Scheduled delegation no longer current');
      const row=this.#db.prepare('SELECT state,owner FROM occurrences WHERE id=?').get(occurrence.id);
      if(row.owner!==this.#owner||!['running','admitted'].includes(row.state))throw Error('Occurrence no longer current');
    };
    const authorize=async()=>{
      guard();
      if(!await bounded(()=>currentPoster(this.#getDiscord(),this.#binding,schedule.origin.sender),signal))
        throw Error('Scheduled requester posting permission unavailable');
      guard();
    };
    try{
      if(schedule.body.capabilityRevision!==this.#capabilityRevision)
        return this.#finish(occurrence,'failed',{reason:'Qualified capability revision changed; new delegation required'});
      if(!snowflake(schedule.confirmation_event)||BigInt(schedule.confirmation_event)<=BigInt(schedule.origin.message))
        throw Error('Delegation confirmation integrity unavailable');
      const timing=schedule.body.timing,offset=occurrence.due_at-timing.startAt;
      const index=timing.repeatEveryMillis===0?0:offset/timing.repeatEveryMillis;
      if(occurrence.id!==digest(['scheduled_occurrence',schedule.id,occurrence.due_at])||offset<0||
          !Number.isSafeInteger(index)||index>=timing.maxOccurrences||(timing.repeatEveryMillis===0&&offset!==0))
        throw Error('Occurrence timing integrity unavailable');
      if(!handler)throw Error('Handler unavailable');
      try{await authorize()}catch{return this.#finish(occurrence,'denied',{reason:'Requester permission unavailable or delegation cancelled'})}
      const expected=canonical(await bounded(()=>handler.capture(schedule.body.parameters,{target:this.#target,signal,assertCurrent:guard}),signal));
      if(digest(expected.target)!==digest(this.#target)||Buffer.byteLength(JSON.stringify(expected))>2048)
        throw Error('Invalid scheduled preconditions');
      guard();applying=true;
      const commit=async atomic=>{
        if(!applying||committed||typeof atomic!=='function')throw Error('Occurrence commit unavailable');
        await authorize();issued=Date.now();lease=issued+1000;leaseStart=performance.now();
        let inside=true;
        try{
          const receipt=atomic((current,effect)=>{
            guard();
            if(!inside||!applying||committed||!leaseCurrent()||digest(canonical(current))!==digest(expected)||typeof effect!=='function')
              throw Error('Occurrence admission unavailable');
            this.#tx(()=>{
              guard();
              this.#db.prepare("UPDATE occurrences SET state='admitted' WHERE id=? AND state='running' AND owner=?")
                .run(occurrence.id,this.#owner);
              this.#audit(occurrence.id,'admitted');
            });
            admitted=true;committed=true;guard();
            if(!leaseCurrent())throw Error('Occurrence lease expired');
            const result=effect();
            if(result&&typeof result.then==='function'){Promise.resolve(result).catch(()=>{});throw Error('Asynchronous occurrence effect')}
            return result;
          });
          if(receipt&&typeof receipt.then==='function'){Promise.resolve(receipt).catch(()=>{});throw Error('Asynchronous occurrence transaction')}
          if(!admitted)throw Error('Occurrence was not admitted');
          return receipt;
        }finally{inside=false}
      };
      const receipt=await bounded(()=>handler.apply(schedule.body.parameters,{expected,target:this.#target,signal,commit,
        operationId:occurrence.id,assertCurrent:guard,getEffectDeadline:()=>{guard();if(!leaseCurrent())throw Error('Lease expired');return lease}}),signal);
      applying=false;guard();
      const evidence=canonical(await bounded(()=>handler.verify(schedule.body.parameters,{expected,receipt,target:this.#target,signal,assertCurrent:guard}),signal));
      guard();
      if(!admitted||evidence.verified!==true||digest(evidence.target)!==digest(this.#target)||!evidence.observation||
          Buffer.byteLength(JSON.stringify(evidence))>12000)throw Error('Scheduled effect unverified');
      return this.#finish(occurrence,'verified',{evidence,delegation:schedule.id,sourceEvent:schedule.confirmation_event});
    }catch{
      return this.#finish(occurrence,admitted?'unknown':'failed',{reason:admitted?
        'Effect may have occurred; reconcile without replay':'Occurrence rejected before admission'});
    }finally{applying=false;this.#active.delete(occurrence.id)}
  }
  async tick(){
    if(!this.#enabled)return {enabled:false,results:[]};
    if(this.#busy)throw Error('Scheduler tick already active');
    this.#busy=true;const results=[];
    try{
      for(let count=0;count<16;count++){
        const {missed,next}=this.#claim();results.push(...missed);
        if(!next)break;
        results.push(await this.#run(next));
      }
      return {enabled:true,results};
    }finally{this.#busy=false}
  }
  recoverInterrupted(){
    // Service-owner operation ONLY after previous workers are known stopped.
    return this.#tx(()=>{
      const rows=this.#db.prepare("SELECT id,schedule_id FROM occurrences WHERE state IN ('running','admitted')").all();
      for(const row of rows){
        this.#db.prepare("UPDATE occurrences SET state='unknown',owner=NULL,result=? WHERE id=?")
          .run(JSON.stringify({reason:'Previous worker interrupted; no replay'}),row.id);
        if(this.#db.prepare("UPDATE schedules SET state='paused' WHERE id=? AND state='active'").run(row.schedule_id).changes)
          this.#audit(row.schedule_id,'paused');
        this.#audit(row.id,'unknown');
      }
      return rows.map(r=>r.id);
    });
  }
  close(){if(this.#busy)throw Error('Cannot close an active scheduler');this.#db.close()}
}
