import {discordAuthority} from './discord-authority.mjs';
import {isConversationReply} from './conversation-selection.mjs';
import {validateOperation} from './operation-catalogue.mjs';

const unavailable=()=>Error('Native conversational administration unavailable');
function bounded(work,signal){
  if(signal.aborted)return Promise.reject(unavailable());
  return new Promise((resolve,reject)=>{
    const abort=()=>reject(unavailable());
    signal.addEventListener('abort',abort,{once:true});
    Promise.resolve().then(()=>{if(signal.aborted)throw unavailable();return work()})
      .then(resolve,reject).finally(()=>signal.removeEventListener('abort',abort));
  });
}
function exact(value,keys){
  if(!value||Object.getPrototypeOf(value)!==Object.prototype||
      Reflect.ownKeys(value).sort().join(',')!==[...keys].sort().join(','))throw unavailable();
  for(const key of keys){
    const descriptor=Object.getOwnPropertyDescriptor(value,key);
    if(!descriptor?.enumerable||!Object.hasOwn(descriptor,'value'))throw unavailable();
  }
}
const same=(a,b)=>a?.action===b?.action&&a?.namespace===b?.namespace&&a?.id===b?.id;

/**
 * Non-executing trusted in-process conversational coordinator. All writes for
 * these stores must share this service owner; it is NOT a remote attestation or
 * a replacement for distributed final-effect admission. No timers or execution.
 */
export function bindConversationIngress({context,binding,events,receipts,journal,executor,scheduler,jobs,getDiscord}){
  const human=discordAuthority(context,binding,getDiscord);
  if(!human||!events||!receipts||!journal||!executor||!scheduler)throw unavailable();
  return bindTrustedConversation({binding,receipts,journal,executor,scheduler,jobs,human,
    nativeEvent:events.resolve(context),resolveNative:records=>events.resolve(context,{pendingRecords:records})});
}

/** Trusted local/attested-host boundary, NEVER a model tool or public HTTP API. */
export function bindTrustedConversation({binding,receipts,journal,executor,scheduler,jobs,human,nativeEvent,resolveNative}){
  if(typeof human?.authorize!=='function'||typeof human?.assertCurrent!=='function'||
      typeof nativeEvent?.assertCurrent!=='function'||typeof resolveNative!=='function')throw unavailable();
  const target=scheduler.assertBinding(binding);receipts.assertBinding(binding);
  executor.assertConversationScope(journal,target);
  jobs?.assertConversationScope(journal,target,binding);
  const initial=nativeEvent,origin=initial.origin;
  const lifetime=signal=>AbortSignal.any([initial.signal,AbortSignal.timeout(10000),...(signal?[signal]:[])]);
  const pending=()=>{
    const maintenance=jobs?.pendingRecords(origin)??[],owned=new Set(jobs?.operationIds()??[]);
    const records=[...journal.pendingRecords(origin).filter(row=>!owned.has(row.id)),
      ...scheduler.pendingRecords(origin,{includeCancellable:true}),...maintenance];
    if(records.length>256)throw Error('Complete pending conversation snapshot exceeds capacity');
    return records;
  };
  const resolve=()=>resolveNative(pending());
  const selected=native=>native.confirmationFor?
    {action:'confirm',namespace:native.confirmationNamespace,id:native.confirmationFor}:
    native.cancellationFor?{action:'cancel',namespace:native.cancellationNamespace,id:native.cancellationFor}:undefined;
  const baseGuard=signal=>{
    if(signal?.aborted||initial.signal.aborted)throw unavailable();
    human.assertCurrent();initial.assertCurrent();
  };
  const authority=(signal,selection)=>{
    const guard=()=>{
      baseGuard(signal);
      // Recompute the complete cross-namespace selection after every async
      // permission wait and immediately before the store's durable transition.
      if(selection&&!same(selection,selected(resolve())))throw Error('Native reply became ambiguous or stale');
    };
    return Object.freeze({origin,assertCurrent:guard,async authorize(){
      guard();await human.authorize();guard();
    }});
  };
  const replay=record=>record.state==='recorded'?{...record.result,duplicate:true}:
    {status:'unknown',receipt:record.id,duplicate:true,reason:'Native event reserved; reconcile without replay',executionEnabled:false};
  async function record(intent,signal,selection,work){
    const actor=authority(signal,selection);
    // Authenticate the writer first, then durably pin the initially selected
    // intent before further waits. A changed selection must never be retried
    // against a different namespace using the same human "yes".
    await bounded(()=>authority(signal).authorize(),signal);baseGuard(signal);
    const claim=receipts.reserve(origin,intent);
    if(claim.duplicate)return replay(claim);
    try{
      actor.assertCurrent();
      const value=await bounded(()=>work(actor),signal);
      baseGuard(signal);
      const result={status:'recorded',namespace:intent.namespace,action:intent.action,
        record:value,executionEnabled:false};
      receipts.finish(origin,result);return result;
    }catch{
      // This durable slot may have changed its target store before a failure.
      // Do not manufacture a new event or replay an uncertain handoff.
      const result={status:'unknown',receipt:claim.id,executionEnabled:false,
        reason:'Conversation handoff uncertain or rejected; inspect stores without replay'};
      receipts.finish(origin,result);return result;
    }
  }
  async function propose(namespace,args,signal){
    signal=lifetime(signal);
    baseGuard(signal);
    if(isConversationReply(initial.text))throw Error('A native reply cannot create a new proposal');
    exact(args,namespace==='schedule'?['operation','parameters','timing']:['operation','parameters']);
    const plan=validateOperation(args.operation,args.parameters);
    if(namespace==='schedule')exact(args.timing,['startAt','repeatEveryMillis','maxOccurrences']);
    const timing=namespace==='schedule'?Object.freeze(Object.fromEntries(
      ['startAt','repeatEveryMillis','maxOccurrences'].map(k=>[k,args.timing[k]]))):undefined;
    const intent={action:'propose',namespace,operation:plan.operation,parameters:plan.parameters,
      ...(namespace==='schedule'?{timing}:{})};
    return record(intent,signal,undefined,actor=>namespace==='schedule'?
      scheduler.propose({operation:plan.operation,parameters:plan.parameters,timing},actor):
      executor.propose({origin,slot:initial.slot,operation:plan.operation,parameters:plan.parameters},actor,signal));
  }
  return Object.freeze({
    proposeOperation:(args,signal)=>propose('operation',args,signal),
    proposeSchedule:(args,signal)=>propose('schedule',args,signal),
    async reply(args,signal){
      signal=lifetime(signal);
      exact(args,[]);baseGuard(signal);
      const previous=receipts.get(origin);
      if(previous){
        if(!['confirm','cancel','rejected_reply'].includes(previous.intent.action))throw Error('Native conversation event already bound');
        await bounded(()=>authority(signal).authorize(),signal);baseGuard(signal);
        if(previous.intent.action==='rejected_reply')throw Error('Native reply is absent, ambiguous, expired or unavailable');
        return replay(previous);
      }
      const native=resolve(),selection=selected(native);
      if(!selection){
        await bounded(()=>authority(signal).authorize(),signal);baseGuard(signal);
        const claim=receipts.reserve(origin,{action:'rejected_reply',namespace:'none'});
        if(!claim.duplicate)receipts.finish(origin,{status:'rejected',executionEnabled:false,
          reason:'Native reply did not identify one eligible target'});
        throw Error('Native reply is absent, ambiguous, expired or unavailable');
      }
      return record(selection,signal,selection,actor=>{
        const backend=selection.namespace==='maintenance'?jobs:selection.namespace==='schedule'?scheduler:executor;
        return selection.action==='confirm'?backend.confirm(selection.id,native.text,actor,signal):
          backend.cancel(selection.id,actor,signal);
      });
    }
  });
}

/** Factory helper only; not imported by the deployed read-only plugin. */
export function conversationalAdministrationTools(context,options){
  if(options?.enabled!==true||!discordAuthority(context,options.binding,options.getDiscord))return null;
  const properties={operation:{type:'string'},parameters:{type:'object'}};
  return [
    ['worldspeaker_admin_propose_operation','Prepare an immediate VoiceSurvival operation. Does not execute it.',
      {...properties},['operation','parameters'],'proposeOperation'],
    ['worldspeaker_admin_propose_schedule','Prepare a bounded explicit UTC schedule. Requires native human confirmation; does not start a worker.',
      {...properties,timing:{type:'object',properties:{startAt:{type:'integer'},repeatEveryMillis:{type:'integer'},
        maxOccurrences:{type:'integer'}},required:['startAt','repeatEveryMillis','maxOccurrences'],additionalProperties:false}},
      ['operation','parameters','timing'],'proposeSchedule'],
    ['worldspeaker_admin_native_reply','Process only the actual native human confirmation/cancellation. Never choose an ambiguous target.',
      {},[],'reply']
  ].map(([name,description,properties,required,method])=>({
    name,label:description,description,parameters:{type:'object',properties,required,additionalProperties:false},
    async execute(callId,args,signal){
      if(typeof callId!=='string'||!callId.length||signal?.aborted)throw unavailable();
      const ingress=options.createIngress?options.createIngress(context):bindConversationIngress({...options,context});
      const result=await ingress[method](args,signal);
      return {content:[{type:'text',text:JSON.stringify(result)}],details:result};
    }
  }));
}
