const snowflake=value=>typeof value==='string'&&/^[1-9]\d{16,19}$/.test(value);
const nonempty=value=>typeof value==='string'&&value.length>0&&value.length<=256;
const operationId=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
const unavailable=()=>new Error('Native Discord event unavailable');

/**
 * Correlates supported stock message_received facts with the actual tool run.
 * No transcript lookup, prompt parsing, latest-message fallback or model input.
 * Observation is not permission: the binder still requires fresh Discord REST.
 */
export class NativeDiscordEvents{
  #binding;
  #now;
  #ttl;
  #limit;
  #events=new Map();
  #ended=new Map();
  #observedTime=0;
  #blockedUntil=0;
  constructor(binding,{now=Date.now,ttlMillis=300000,limit=256}={}){
    if(!snowflake(binding?.guild)||!snowflake(binding?.channel)||!nonempty(binding?.agent)||
        !nonempty(binding?.account)||typeof now!=='function'||!Number.isSafeInteger(ttlMillis)||
        ttlMillis<1||ttlMillis>300000||!Number.isSafeInteger(limit)||limit<1||limit>256)throw unavailable();
    this.#binding=Object.freeze({...binding});this.#now=now;this.#ttl=ttlMillis;this.#limit=limit;
  }
  #clock(){
    const now=this.#now();
    if(!Number.isSafeInteger(now)||now<0||now>Number.MAX_SAFE_INTEGER-this.#ttl)throw unavailable();
    this.#observedTime=Math.max(this.#observedTime,now);
    return this.#observedTime;
  }
  #key(runId,sessionKey){
    if(!nonempty(runId)||!nonempty(sessionKey))throw unavailable();
    return JSON.stringify([runId,sessionKey]);
  }
  #prune(now){
    for(const [key,entry] of this.#events)if(entry.expires<=now){entry.controller.abort();this.#events.delete(key)}
    for(const [key,expires] of this.#ended)if(expires<=now)this.#ended.delete(key);
  }
  observe(event,ctx){
    const now=this.#clock();this.#prune(now);
    if(now<this.#blockedUntil)return false;
    let key;
    try{key=this.#key(ctx?.runId,ctx?.sessionKey)}catch{return false}
    if(this.#ended.has(key))return false;
    const valid=ctx.channelId==='discord'&&ctx.accountId===this.#binding.account&&
      ctx.conversationId===this.#binding.channel&&snowflake(event?.messageId)&&snowflake(event?.senderId)&&
      (ctx.messageId===undefined||ctx.messageId===event.messageId)&&
      (ctx.senderId===undefined||ctx.senderId===event.senderId)&&
      (event.runId===undefined||event.runId===ctx.runId)&&
      (event.sessionKey===undefined||event.sessionKey===ctx.sessionKey)&&
      event.threadId===undefined&&typeof event.content==='string'&&Buffer.byteLength(event.content)<=16384;
    const previous=this.#events.get(key);
    if(!valid){
      if(previous){previous.conflicted=true;previous.controller.abort()}
      return false;
    }
    const facts={message:event.messageId,sender:event.senderId,text:event.content};
    if(previous){
      if(JSON.stringify(previous.facts)!==JSON.stringify(facts)){previous.conflicted=true;previous.controller.abort()}
      return !previous.conflicted;
    }
    if(this.#events.size>=this.#limit)return false;
    this.#events.set(key,{facts:Object.freeze(facts),expires:now+this.#ttl,conflicted:false,controller:new AbortController()});
    return true;
  }
  end(event,ctx){
    let key;
    try{
      if(event?.runId!==undefined&&event.runId!==ctx?.runId)return;
      key=this.#key(ctx?.runId,ctx?.sessionKey);
    }catch{return}
    const now=this.#clock();this.#prune(now);
    this.#events.get(key)?.controller.abort();this.#events.delete(key);
    // Bounded tombstones prevent an observed end from being undone by a late
    // duplicate message hook. When full, existing tombstones are not evicted.
    if(this.#ended.size<this.#limit)this.#ended.set(key,now+this.#ttl);
    else this.#blockedUntil=Math.max(this.#blockedUntil,now+this.#ttl);
  }
  resolve(context,{pendingRecords=[]}={}){
    const now=this.#clock();this.#prune(now);
    const key=this.#key(context?.runId,context?.sessionKey),entry=this.#events.get(key);
    const sessionId=context?.sessionId;
    const identity=()=>{
      if(!entry||entry.conflicted||this.#events.get(key)!==entry||this.#ended.has(key)||
          this.#clock()>=entry.expires||context.agentId!==this.#binding.agent||
          context.agentAccountId!==this.#binding.account||context.messageChannel!=='discord'||
          context.nativeChannelId!==this.#binding.channel||context.requesterSenderId!==entry.facts.sender||
          context.sessionId!==sessionId||!nonempty(sessionId)||
          this.#key(context.runId,context.sessionKey)!==key||
          context.backgroundRun!==undefined||context.memoryFlush!==undefined||context.conversationRecall!==undefined||
          (context.inputProvenance!==undefined&&context.inputProvenance?.kind!=='external_user')||
          typeof context.assertInvocationCurrent!=='function')throw unavailable();
    };
    identity();
    const origin=Object.freeze({platform:'discord',guild:this.#binding.guild,channel:this.#binding.channel,
      sender:entry.facts.sender,message:entry.facts.message});
    if(!Array.isArray(pendingRecords)||pendingRecords.length>256)throw unavailable();
    const pending=new Map();
    for(const record of pendingRecords){
      if(!record||!operationId(record.id)||!record.origin||
          !['guild','channel','sender','message'].every(k=>snowflake(record.origin[k])))throw unavailable();
      const namespace=record.namespace??'operation';
      // Other current channel posters may explicitly cancel a schedule, but a
      // bare reply never selects someone else's proposal or delegation.
      const explicitForeignCancellation=['schedule','maintenance'].includes(namespace)&&
        [`cancel ${record.id}`,`cancel ${namespace} ${record.id}`].includes(entry.facts.text.trim().toLowerCase());
      if(!['guild','channel'].every(k=>record.origin[k]===origin[k])||
          record.origin.sender!==origin.sender&&!explicitForeignCancellation||
          BigInt(record.origin.message)>=BigInt(origin.message))continue;
      const recordKey=namespace+':'+record.id;
      if(!['operation','schedule','maintenance'].includes(namespace)||pending.has(recordKey))throw unavailable();
      pending.set(recordKey,record);
    }
    const text=entry.facts.text;
    const selection=selectConversationAction(text,[...pending.values()],now);
    return Object.freeze({origin,sessionId,runId:context.runId,slot:0,text,signal:entry.controller.signal,
      // A single host-owned slot deliberately limits this first adapter to one
      // administrative proposal per human message, stable across model retries.
      ...selection?.action==='confirm'?{confirmationFor:selection.id,confirmationNamespace:selection.namespace}:{},
      ...selection?.action==='cancel'?{cancellationFor:selection.id,cancellationNamespace:selection.namespace}:{},
      assertCurrent:identity});
  }
  stats(){this.#prune(this.#clock());return {events:this.#events.size,ended:this.#ended.size}}
}

/** Registration helper only; not wired into the deployed read-only plugin. */
export function registerNativeDiscordEvents(api,binding,options){
  const events=new NativeDiscordEvents(binding,options);
  api.on('message_received',(event,ctx)=>{events.observe(event,ctx)});
  api.on('agent_end',(event,ctx)=>{events.end(event,ctx)});
  return events;
}
import {selectConversationAction} from './conversation-selection.mjs';

