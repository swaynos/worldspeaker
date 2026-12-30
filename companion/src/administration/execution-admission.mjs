import {randomBytes} from 'node:crypto';
import {performance} from 'node:perf_hooks';
import {validateOperation} from './operation-catalogue.mjs';
import {discordAuthority} from './discord-authority.mjs';
import {frameReader,writeFrame} from './admission-wire.mjs';
import {executionBinding} from './admission-binding.mjs';
import {conversationSource,conversationDigest} from './conversation-wire.mjs';
import {receiptExecutionRecord} from './execution-receipt.mjs';
export {executionBinding} from './admission-binding.mjs';
const id=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
const snowflake=value=>typeof value==='string'&&/^[1-9]\d{16,19}$/.test(value);
const text=value=>typeof value==='string'&&value.length>0&&value.length<=256;
function exact(value,keys){
  if(!value||typeof value!=='object'||Array.isArray(value)||
      Object.keys(value).sort().join(',')!==[...keys].sort().join(','))throw Error('Invalid execution admission');
}
function requiredOrigin(record){
  const plan=validateOperation(record.operation,record.parameters.arguments);
  const origin={...record.origin,message:plan.requiresConfirmation?record.confirmationEvent:record.origin.message};
  if(!['guild','channel','sender','message'].every(k=>snowflake(origin[k])))throw Error('Execution event unavailable');
  return origin;
}

/** Trusted host approver, not model-visible arguments or an execution tool. */
export function bindExecutionApprover({context,binding,nativeEvent,getDiscord,record}){
  record=structuredClone(record);
  const authority=discordAuthority(context,binding,getDiscord),digest=executionBinding(record),origin=requiredOrigin(record);
  if(!authority||typeof nativeEvent?.assertCurrent!=='function'||
      !['platform','guild','channel','sender','message'].every(k=>nativeEvent.origin?.[k]===origin[k])||
      nativeEvent.sessionId!==context.sessionId||nativeEvent.runId!==context.runId||
      (validateOperation(record.operation,record.parameters.arguments).requiresConfirmation&&
        (nativeEvent.confirmationFor!==record.id||
          nativeEvent.confirmationNamespace!==undefined&&nativeEvent.confirmationNamespace!=='operation')))
    throw Error('Execution event unavailable');
  const event=structuredClone({origin,sessionId:context.sessionId,runId:context.runId});
  const assertCurrent=()=>{authority.assertCurrent();nativeEvent.assertCurrent()};
  const used=new Set();
  return Object.freeze({
    start:Object.freeze({version:2,type:'start',source:conversationSource(binding),operationId:record.id,digest,event}),
    signal:nativeEvent.signal,
    assertCurrent,
    async grant(challenge,signal){
      exact(challenge,['type','operationId','digest','challengeId','budgetMillis']);
      assertCurrent();
      if(signal?.aborted||challenge.type!=='authorize'||challenge.operationId!==record.id||
          challenge.digest!==digest||!id(challenge.challengeId)||used.has(challenge.challengeId)||used.size>=16||
          challenge.budgetMillis!==1000)
        throw Error('Execution challenge unavailable');
      used.add(challenge.challengeId);
      const began=performance.now();
      await authority.authorize();assertCurrent();
      if(signal?.aborted||performance.now()-began>=1000)
        throw Error('Execution authorization expired');
      return {type:'grant',operationId:record.id,digest,challengeId:challenge.challengeId,
        validForMillis:1000};
    }
  });
}

/**
 * Optional pinned-mTLS duplex handler. Default-off even if registered.
 * The backend owns synchronous dispatch; Minecraft enforces the propagated
 * final deadline on its server thread. Production cross-host and genuine-user
 * qualification are still required.
 */
export function createExecutionAdmission({executor,journal,binding,receipts,enabled=false,now=Date.now}){
  if(!executor||!journal||!snowflake(binding?.guild)||!snowflake(binding?.channel)||typeof enabled!=='boolean')
    throw Error('Invalid execution admission configuration');
  receipts?.assertBinding(binding);
  return async(req,res,{signal,assertCurrent})=>{
    if(!enabled)throw Error('Remote execution admission disabled');
    const reader=frameReader(req);
    try{
      const start=await reader.read(signal);
      exact(start,['version','type','source','operationId','digest','event']);
      exact(start.source,['agent','account','guild','channel']);
      exact(start.event,['origin','sessionId','runId']);
      exact(start.event.origin,['platform','guild','channel','sender','message']);
      if(start.version!==2||start.type!=='start'||!id(start.operationId)||!id(start.digest)||
          conversationDigest(start.source)!==conversationDigest(conversationSource(binding))||
          ![start.event.sessionId,start.event.runId].every(text))throw Error('Invalid execution start');
      const record=journal.get(start.operationId),origin=requiredOrigin(record);
      if(origin.platform!=='discord'||origin.guild!==binding.guild||origin.channel!==binding.channel||
          !['platform','guild','channel','sender','message'].every(k=>start.event.origin[k]===origin[k])||
          executionBinding(record)!==start.digest)throw Error('Execution binding mismatch');
      const assertReceipt=()=>{
        if(!receipts)return;
        const receipt=receipts.get(origin);
        if(receipt?.state!=='recorded')throw Error('Durable conversation receipt unavailable');
        const prepared=receiptExecutionRecord(receipt.result);
        executor.assertConversationScope(journal,prepared.parameters.precondition.target);
        if(prepared.id!==record.id||executionBinding(prepared)!==start.digest)
          throw Error('Execution does not match the durable conversation receipt');
      };
      assertReceipt();
      let grant,issuedAt,issuedMono;
      const guard=()=>{assertCurrent();if(signal.aborted)throw Error('Execution request ended');assertReceipt()};
      res.setHeader('content-type','application/x-ndjson');res.flushHeaders();
      const authority={
        origin,assertCurrent:guard,
        async authorize(){
          guard();
          grant=undefined;
          const challengeId=randomBytes(32).toString('hex'),began=now(),mono=performance.now();
          writeFrame(res,{type:'authorize',operationId:record.id,digest:start.digest,challengeId,budgetMillis:1000});
          const response=await reader.read(AbortSignal.any([signal,AbortSignal.timeout(1000)]));guard();
          exact(response,['type','operationId','digest','challengeId','validForMillis']);
          const at=now();
          if(response.type!=='grant'||response.operationId!==record.id||response.digest!==start.digest||
              response.challengeId!==challengeId||response.validForMillis!==1000||!Number.isSafeInteger(began)||
              began<0||at<began||at>=began+1000||performance.now()-mono>=1000)throw Error('Execution grant unavailable');
          grant=response;
          // Age from challenge emission, never from receipt of a remote clock.
          issuedAt=began;issuedMono=mono;
        },
        assertEffectCurrent(){
          guard();
          if(!grant||now()<issuedAt||now()>=issuedAt+1000||
              performance.now()-issuedMono>=1000||executionBinding(journal.get(record.id))!==start.digest)
            throw Error('Final execution admission expired');
        },
        getEffectDeadline(){
          this.assertEffectCurrent();
          return issuedAt+1000;
        }
      };
      const result=await executor.execute(record.id,authority,signal);
      guard();
      writeFrame(res,{type:'result',operationId:record.id,digest:start.digest,record:result});res.end();
    }finally{reader.close()}
  };
}
