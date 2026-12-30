import {createHash} from 'node:crypto';
import {validateOperation} from './operation-catalogue.mjs';

const snowflake=value=>typeof value==='string'&&/^[1-9]\d{16,19}$/.test(value);
const uuid=value=>typeof value==='string'&&/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(value);
function normalize(value,depth=0){
  if(depth>8)throw Error('Administrative evidence nesting limit');
  if(value===null||typeof value==='string'||typeof value==='boolean')return value;
  if(typeof value==='number'&&Number.isFinite(value))return value;
  if(Array.isArray(value))return Object.freeze(value.map(item=>normalize(item,depth+1)));
  if(!value||typeof value!=='object'||Object.getPrototypeOf(value)!==Object.prototype)
    throw Error('Invalid administrative evidence');
  const result={};
  for(const key of Reflect.ownKeys(value).sort()){
    const descriptor=Object.getOwnPropertyDescriptor(value,key);
    if(typeof key!=='string'||!descriptor.enumerable||!Object.hasOwn(descriptor,'value')||
        ['__proto__','constructor','prototype'].includes(key))throw Error('Invalid administrative evidence');
    result[key]=normalize(descriptor.value,depth+1);
  }
  return Object.freeze(result);
}
const digest=value=>createHash('sha256').update(JSON.stringify(normalize(value))).digest('hex');
const originCopy=origin=>{
  if(!origin||origin.platform!=='discord'||!['guild','channel','sender','message'].every(key=>snowflake(origin[key])))
    throw Error('Trusted Discord event required');
  return Object.freeze(Object.fromEntries(['platform','guild','channel','sender','message'].map(k=>[k,origin[k]])));
};
function snapshot(value,target){
  const copy=normalize(value);
  if(!copy||Object.keys(copy).sort().join(',')!=='state,target'||digest(copy.target)!==digest(target)||
      !copy.state||Array.isArray(copy.state)||typeof copy.state!=='object'||
      Buffer.byteLength(JSON.stringify(copy))>2048)throw Error('Invalid target preconditions');
  return copy;
}
async function bounded(work,signal){
  if(signal?.aborted)throw Error('Administrative request cancelled');
  return new Promise((resolve,reject)=>{
    const stop=()=>reject(Error('Administrative request cancelled'));
    signal?.addEventListener('abort',stop,{once:true});
    // Retain rejection handlers even if cancellation wins, so a late callback
    // cannot create an unhandled rejection or a second state transition.
    Promise.resolve().then(()=>{
      if(signal?.aborted)throw Error('Administrative request cancelled');
      return work();
    }).then(resolve,reject).finally(()=>signal?.removeEventListener('abort',stop));
  });
}

/**
 * In-process adapter for trusted handlers that own an atomic mutation boundary.
 * A handler may await its execution lane, then await commit(atomic). Commit
 * reauthorizes asynchronously before calling atomic(admit). Inside that
 * synchronous transaction the handler reads fresh state and calls
 * admit(current,effect); neither the transaction nor the effect may yield.
 * It must not mutate outside commit or treat a console response as verification.
 *
 * No handlers or mutations are enabled by default. This is not yet a deployed
 * Minecraft backend, a Discord ingress adapter, or a distributed commit protocol.
 */
export class AdministrativeExecutor{
  #journal;
  #handlers;
  #target;
  #enabled;
  #confirmationTtlMillis;
  #timeoutMillis;
  #inflight=new Set();
  constructor({journal,target,handlers,mutationsEnabled=false,confirmationTtlMillis=300000,timeoutMillis=10000}){
    if(!journal||target?.server!=='VoiceSurvival'||!uuid(target.worldId)||
        Object.keys(target).sort().join(',')!=='server,worldId'||
        typeof mutationsEnabled!=='boolean'||!Number.isSafeInteger(confirmationTtlMillis)||
        confirmationTtlMillis<=0||confirmationTtlMillis>3600000||
        !Number.isSafeInteger(timeoutMillis)||timeoutMillis<=0||timeoutMillis>600000)
      throw Error('Invalid administrative executor configuration');
    this.#journal=journal;this.#target=normalize(target);this.#enabled=mutationsEnabled;
    this.#confirmationTtlMillis=confirmationTtlMillis;
    this.#timeoutMillis=timeoutMillis;
    this.#handlers=new Map();
    for(const [name,handler] of Object.entries(handlers??{})){
      if(!['capture','apply','verify'].every(key=>typeof handler[key]==='function'))
        throw Error('Administrative handler requires capture, apply and independent verification');
      this.#handlers.set(name,Object.freeze({
        capture:handler.capture.bind(handler),apply:handler.apply.bind(handler),verify:handler.verify.bind(handler)
      }));
    }
  }
  #signal(signal){
    const timeout=AbortSignal.timeout(this.#timeoutMillis);
    return signal?AbortSignal.any([signal,timeout]):timeout;
  }
  assertConversationScope(journal,target){
    if(journal!==this.#journal||digest(target)!==digest(this.#target))
      throw Error('Conversation executor/store scope mismatch');
  }
  #authority(authority,expected,signal){
    if(signal?.aborted||typeof authority?.authorize!=='function'||typeof authority?.assertCurrent!=='function'||
        digest(originCopy(authority.origin))!==digest(expected))throw Error('Administrative request authority unavailable');
    try{authority.assertCurrent()}catch{throw Error('Administrative request authority unavailable')}
  }
  async #authorize(authority,expected,signal){
    this.#authority(authority,expected,signal);
    try{await bounded(()=>authority.authorize(),signal)}catch{throw Error('Administrative request authority unavailable')}
    this.#authority(authority,expected,signal);
  }
  #effectAuthority(authority){
    if(authority.assertEffectCurrent===undefined)return;
    if(typeof authority.assertEffectCurrent!=='function')throw Error('Invalid final-effect authority');
    const result=authority.assertEffectCurrent();
    if(result&&typeof result.then==='function'){
      Promise.resolve(result).catch(()=>{});
      throw Error('Final-effect authority must be synchronous');
    }
  }
  async propose({origin,slot,operation,parameters},authority,signal){
    signal=this.#signal(signal);
    const requestOrigin=originCopy(origin),plan=validateOperation(operation,parameters);
    const handler=this.#handlers.get(plan.operation);
    if(!handler)throw Error('Administrative operation has no installed handler');
    await this.#authorize(authority,requestOrigin,signal);
    const previous=this.#journal.find(requestOrigin,slot);
    if(previous){
      if(previous.operation!==plan.operation||digest(previous.parameters.arguments)!==digest(plan.parameters))
        throw Error('Discord operation already bound to different arguments');
      return {...previous,duplicate:true,mutationsEnabled:this.#enabled};
    }
    let captured;
    try{
      captured=await bounded(()=>handler.capture(plan.parameters,{
        target:this.#target,signal,assertCurrent:()=>this.#authority(authority,requestOrigin,signal)
      }),signal);
    }catch{throw Error('Administrative preconditions unavailable')}
    const expected=snapshot(captured,this.#target);
    this.#authority(authority,requestOrigin,signal);
    let record=this.#journal.prepare(requestOrigin,slot,plan.operation,{arguments:plan.parameters,precondition:expected});
    if(record.duplicate)return {...record,mutationsEnabled:this.#enabled};
    if(plan.requiresConfirmation)record=this.#journal.requestConfirmation(record.id,this.#confirmationTtlMillis);
    return {...record,duplicate:false,mutationsEnabled:this.#enabled};
  }
  async confirm(id,trustedMessageText,authority,signal){
    signal=this.#signal(signal);
    const origin=originCopy(authority?.origin);
    const record=this.#journal.get(id);
    if(!['guild','channel','sender'].every(k=>origin[k]===record.origin[k]))
      throw Error('Confirmation requester mismatch');
    await this.#authorize(authority,origin,signal);
    // trustedMessageText must be provided by the host ingress adapter, not a
    // model argument. The journal checks the later event and exact acceptance.
    return this.#journal.confirm(id,origin,trustedMessageText);
  }
  async cancel(id,authority,signal){
    signal=this.#signal(signal);
    const origin=originCopy(authority?.origin);
    const record=this.#journal.get(id);
    if(!['guild','channel','sender'].every(k=>origin[k]===record.origin[k]))
      throw Error('Cancellation requester mismatch');
    await this.#authorize(authority,origin,signal);
    return this.#journal.cancel(id,origin);
  }
  async execute(id,authority,signal){
    signal=this.#signal(signal);
    if(!this.#enabled)throw Error('Administrative mutations are disabled');
    if(this.#inflight.has(id))throw Error('Administrative operation already in progress');
    if(this.#inflight.size>=16)throw Error('Administrative executor is busy');
    const record=this.#journal.get(id);
    const plan=validateOperation(record.operation,record.parameters.arguments);
    const handler=this.#handlers.get(plan.operation);
    if(!handler)throw Error('Administrative operation has no installed handler');
    const expected=snapshot(record.parameters.precondition,this.#target);
    const origin=originCopy({...record.origin,message:plan.requiresConfirmation?record.confirmationEvent:record.origin.message});
    // Replayed terminal records are returned, not executed. Reading another
    // requester's audit history is deliberately not provided by this interface.
    await this.#authorize(authority,origin,signal);
    if(['verified','failed','unknown','cancelled'].includes(record.state))return {...record,duplicate:true};
    if(record.state!==(plan.requiresConfirmation?'confirmed':'requested'))
      throw Error('Administrative operation is not ready');
    if(this.#inflight.has(id))throw Error('Administrative operation already in progress');
    if(this.#inflight.size>=16)throw Error('Administrative executor is busy');
    this.#inflight.add(id);
    let committed=false,applying=false,committing=false;
    try{
      // Permission can change while preparing a request or awaiting confirmation.
      await this.#authorize(authority,origin,signal);
      applying=true;
      const commit=async atomic=>{
        if(!applying||committed||committing||typeof atomic!=='function')throw Error('Administrative commit unavailable');
        committing=true;
        let atomicActive=false;
        try{
          // A handler can have waited in its execution queue. Do not reuse the
          // permission result from before that wait.
          await this.#authorize(authority,origin,signal);
          if(!applying||committed)throw Error('Administrative commit unavailable');
          atomicActive=true;
          const admit=(current,effect)=>{
            if(!atomicActive||!applying||committed||typeof effect!=='function')
              throw Error('Administrative commit unavailable');
            this.#authority(authority,origin,signal);
            if(digest(snapshot(current,this.#target))!==digest(expected))
              throw Error('Administrative preconditions changed; issue a new request');
            this.#effectAuthority(authority);
            this.#journal.begin(id,{requiresConfirmation:plan.requiresConfirmation});
            committed=true;
            // Durable admission itself can take time. An expired remote grant
            // must not initiate an effect after the journal fsync returns.
            this.#effectAuthority(authority);
            const result=effect();
            if(result&&typeof result.then==='function'){
              Promise.resolve(result).catch(()=>{});
              throw Error('Asynchronous final effects require a separately qualified protocol');
            }
            return result;
          };
          const result=atomic(admit);
          if(result&&typeof result.then==='function'){
            Promise.resolve(result).catch(()=>{});
            throw Error('Administrative atomic transaction must be synchronous');
          }
          if(!committed)throw Error('Atomic transaction did not admit an effect');
          return result;
        }finally{atomicActive=false;committing=false}
      };
      let receipt;
      try{
        receipt=await bounded(()=>handler.apply(plan.parameters,{expected,target:this.#target,signal,commit,
          assertCurrent:()=>this.#authority(authority,origin,signal),operationId:id,
          getEffectDeadline:()=>{
            this.#authority(authority,origin,signal);this.#effectAuthority(authority);
            return authority.getEffectDeadline?.()??Date.now()+1000;
          }}),signal);
      }finally{applying=false}
      if(!committed)throw Error('Administrative handler did not use the commit boundary');
      this.#authority(authority,origin,signal);
      const evidence=normalize(await bounded(()=>handler.verify(plan.parameters,{
        expected,receipt,target:this.#target,signal,assertCurrent:()=>this.#authority(authority,origin,signal)
      }),signal));
      this.#authority(authority,origin,signal);
      if(evidence?.verified!==true||digest(evidence.target)!==digest(this.#target)||
          !evidence.observation||typeof evidence.observation!=='object'||
          Buffer.byteLength(JSON.stringify(evidence))>12000)
        return this.#journal.finish(id,'unknown',{reason:'Independent verification did not establish the requested result'});
      return this.#journal.finish(id,'verified',{evidence});
    }catch{
      // Error strings can contain credentials, command output or private paths.
      // Preserve classification, not arbitrary exception text.
      if(committed)return this.#journal.finish(id,'unknown',{reason:'Effect may have occurred; reconcile before any retry'});
      const current=this.#journal.get(id);
      if(['requested','confirmed'].includes(current.state))
        return this.#journal.failBeforeExecution(id,{reason:'Request rejected before effect dispatch'});
      return current;
    }finally{
      applying=false;
      this.#inflight.delete(id);
    }
  }
}
