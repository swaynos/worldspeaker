import {randomBytes} from 'node:crypto';
import {performance} from 'node:perf_hooks';
import {discordAuthority} from './discord-authority.mjs';
import {bindTrustedConversation} from './conversation-ingress.mjs';
import {selectConversationAction} from './conversation-selection.mjs';
import {frameReader,writeFrame} from './admission-wire.mjs';
import {conversationDigest,conversationExact,conversationId,conversationSource,conversationWireVersion,validateConversationStart} from './conversation-wire.mjs';

/** gateway-host-only native approver. No identities or text come from model args. */
export function bindConversationApprover({context,binding,events,getDiscord,action,payload}){
  const human=discordAuthority(context,binding,getDiscord);
  if(!human)throw Error('Native conversational authority unavailable');
  const native=events.resolve(context);
  const body={version:conversationWireVersion,type:'conversation_start',source:conversationSource(binding),
    event:{origin:native.origin,runId:native.runId,sessionId:native.sessionId,slot:native.slot,text:native.text},action,payload};
  const start=structuredClone({...body,requestId:conversationDigest(body)});
  validateConversationStart(start,binding);
  const digest=conversationDigest(start),used=new Set();
  const guard=()=>{human.assertCurrent();native.assertCurrent()};
  return Object.freeze({
    start,signal:native.signal,assertCurrent:guard,
    async grant(challenge,signal){
      conversationExact(challenge,['type','requestId','digest','challengeId','budgetMillis']);
      guard();
      if(signal?.aborted||challenge.type!=='conversation_authorize'||challenge.requestId!==start.requestId||
          challenge.digest!==digest||!conversationId(challenge.challengeId)||used.has(challenge.challengeId)||
          used.size>=8||challenge.budgetMillis!==1000)throw Error('Conversation challenge unavailable');
      used.add(challenge.challengeId);
      const began=performance.now();
      await human.authorize();guard();
      if(signal?.aborted||performance.now()-began>=1000)throw Error('Conversation permission expired');
      return {type:'conversation_grant',requestId:start.requestId,digest,challengeId:challenge.challengeId,
        validForMillis:1000};
    }
  });
}

/**
 * server-host owner of the complete snapshot and receipts. Preparation ONLY.
 * Pinned authenticated transport is mandatory. No execution or ticking path.
 */
export function createConversationAdmission({binding,receipts,journal,executor,scheduler,jobs,enabled=false,now=Date.now,report=()=>{}}){
  const target=scheduler.assertBinding(binding);receipts.assertBinding(binding);
  executor.assertConversationScope(journal,target);
  jobs?.assertConversationScope(journal,target,binding);
  if(typeof enabled!=='boolean'||typeof now!=='function')throw Error('Invalid conversation admission');
  return async(req,res,{signal,assertCurrent})=>{
    if(!enabled)throw Error('Conversation admission disabled');
    const reader=frameReader(req,{maxBytes:65536,maxFrames:12});
    try{
      const start=validateConversationStart(await reader.read(signal),binding),digest=conversationDigest(start);
      report({stage:'start_validated'});
      let grant,issuedAt,issuedMono;
      const transportGuard=()=>{assertCurrent();if(signal.aborted)throw Error('Conversation connection ended')};
      const guard=()=>{
        transportGuard();
        if(!grant||now()<issuedAt||now()>=issuedAt+1000||performance.now()-issuedMono>=1000)
          throw Error('Conversation source authorization expired');
      };
      res.setHeader('content-type','application/x-ndjson');res.flushHeaders();
      const human={assertCurrent:guard,async authorize(){
        transportGuard();
        const challengeId=randomBytes(32).toString('hex'),began=now(),mono=performance.now();
        writeFrame(res,{type:'conversation_authorize',requestId:start.requestId,digest,challengeId,budgetMillis:1000});
        const response=await reader.read(AbortSignal.any([signal,AbortSignal.timeout(1000)]));transportGuard();
        conversationExact(response,['type','requestId','digest','challengeId','validForMillis']);
        const at=now();
        report({stage:'grant_received',elapsedMillis:performance.now()-mono,remaining:began+1000-at});
        if(response.type!=='conversation_grant'||response.requestId!==start.requestId||response.digest!==digest||
            response.challengeId!==challengeId||response.validForMillis!==1000||!Number.isSafeInteger(began)||
            began<0||at<began||at>=began+1000||performance.now()-mono>=1000)
          throw Error('Conversation grant unavailable');
        // Conservatively age the grant from BEFORE the network challenge.
        // No source timestamp, clock-skew grace or receiving-side renewal.
        grant=response;issuedAt=began;issuedMono=mono;
      }};
      await human.authorize();guard();
      // These are authenticated source attestations, not a new Discord event.
      const native=Object.freeze({origin:Object.freeze({...start.event.origin}),runId:start.event.runId,
        sessionId:start.event.sessionId,slot:0,text:start.event.text,signal,assertCurrent:guard});
      const resolveNative=records=>{
        guard();
        if(!Array.isArray(records)||records.length>256)throw Error('Complete conversation snapshot unavailable');
        const origin=native.origin;
        const eligible=records.filter(record=>{
          const foreignCancel=['schedule','maintenance'].includes(record.namespace)&&
            [`cancel ${record.id}`,`cancel ${record.namespace} ${record.id}`].includes(native.text.trim().toLowerCase());
          return record.origin.platform==='discord'&&record.origin.guild===origin.guild&&record.origin.channel===origin.channel&&
            (record.origin.sender===origin.sender||foreignCancel)&&BigInt(record.origin.message)<BigInt(origin.message);
        });
        const selection=selectConversationAction(native.text,eligible,now());
        return {...native,...selection?.action==='confirm'?
          {confirmationFor:selection.id,confirmationNamespace:selection.namespace}:{},
        ...selection?.action==='cancel'?{cancellationFor:selection.id,cancellationNamespace:selection.namespace}:{}};
      };
      let result;
      try{
        const coordinator=bindTrustedConversation({binding,receipts,journal,executor,scheduler,jobs,human,
          nativeEvent:native,resolveNative});
        if(start.action==='maintenance_submit'||start.action==='maintenance_status'){
          if(!jobs)throw Error('Maintenance job RPC unavailable');
          const authority={origin:native.origin,assertCurrent:guard,authorize:()=>human.authorize()};
          const job=start.action==='maintenance_submit'?await jobs.submit(authority):await jobs.status(start.payload.job,authority);
          guard();result={status:'recorded',namespace:'maintenance',action:start.action,job,executionEnabled:false};
        }else if(start.action==='reply')result=await coordinator.reply(start.payload,signal);
        else result=await coordinator[start.action==='propose_schedule'?'proposeSchedule':'proposeOperation'](start.payload,signal);
      }catch{
        const receipt=receipts.get(native.origin);
        result=receipt?.state==='recorded'&&receipt.result?.status==='rejected'?receipt.result:
          {status:'unavailable',executionEnabled:false,reason:'Conversation rejected or unavailable; do not replay uncertain handoffs'};
      }
      transportGuard();
      writeFrame(res,{type:'conversation_result',requestId:start.requestId,digest,result});res.end();
    }finally{reader.close()}
  };
}
