import {createHash} from 'node:crypto';
import {discordAuthority} from './discord-authority.mjs';
import {validateOperation} from './operation-catalogue.mjs';

const snowflake=value=>typeof value==='string'&&/^[1-9]\d{16,19}$/.test(value);
const id=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
const unavailable=()=>new Error('Trusted administrative ingress unavailable');

/**
 * Trusted host API, NOT a model tool schema. nativeEvent must come from an
 * authenticated ingress resolver, including its durable host-assigned slot.
 * No production resolver or execution authority is installed by this module.
 */
export function bindMutationIngress({context,binding,nativeEvent,getDiscord,send,now=Date.now}){
  const authority=discordAuthority(context,binding,getDiscord);
  if(!authority||typeof send!=='function'||typeof now!=='function')throw unavailable();
  const origin=nativeEvent?.origin;
  if(typeof nativeEvent?.assertCurrent!=='function'||!origin||Object.keys(origin).sort().join(',')!=='channel,guild,message,platform,sender'||
      origin.platform!=='discord'||origin.guild!==binding.guild||origin.channel!==binding.channel||
      origin.sender!==authority.requester.sender||!['guild','channel','sender','message'].every(k=>snowflake(origin[k]))||
      nativeEvent.sessionId!==context.sessionId||nativeEvent.runId!==context.runId||
      !Number.isSafeInteger(nativeEvent.slot)||nativeEvent.slot<0||nativeEvent.slot>31||
      (nativeEvent.confirmationFor!==undefined&&!id(nativeEvent.confirmationFor))||
      (nativeEvent.cancellationFor!==undefined&&!id(nativeEvent.cancellationFor)))throw unavailable();
  const captured=structuredClone({origin,sessionId:nativeEvent.sessionId,runId:nativeEvent.runId,slot:nativeEvent.slot});
  const confirmationFor=nativeEvent.confirmationFor,cancellationFor=nativeEvent.cancellationFor;
  const text=nativeEvent.text;
  const assertNativeCurrent=nativeEvent.assertCurrent;
  const assertCurrent=()=>{authority.assertCurrent();assertNativeCurrent()};
  async function invoke(action,payload,signal){
    assertCurrent();
    if(signal?.aborted)throw unavailable();
    await authority.authorize();
    assertCurrent();
    if(signal?.aborted)throw unavailable();
    const issuedAt=now();
    if(!Number.isSafeInteger(issuedAt)||issuedAt<0||issuedAt>Number.MAX_SAFE_INTEGER-5000)throw unavailable();
    const requestId=createHash('sha256').update(JSON.stringify([captured.origin,captured.slot,action,payload])).digest('hex');
    const envelope={version:2,requestId,action,event:structuredClone(captured),
      authorization:{issuedAt,expiresAt:issuedAt+5000},payload};
    const result=await send({envelope,signal,assertCurrent});
    assertCurrent();
    if(signal?.aborted)throw unavailable();
    return result;
  }
  return Object.freeze({
    propose(modelArguments,signal){
      if(!modelArguments||Object.keys(modelArguments).sort().join(',')!=='operation,parameters')throw unavailable();
      const plan=validateOperation(modelArguments.operation,modelArguments.parameters);
      return invoke('propose',{operation:plan.operation,parameters:plan.parameters},signal);
    },
    confirm(signal){
      // The host must resolve an explicit or unique pending proposal. The model
      // cannot choose which ambiguous "yes" to bind or supply acceptance text.
      if(!confirmationFor||nativeEvent.confirmationNamespace!==undefined&&nativeEvent.confirmationNamespace!=='operation'||
          typeof text!=='string'||Buffer.byteLength(text)>256)throw unavailable();
      return invoke('confirm',{id:confirmationFor,text},signal);
    },
    cancel(signal){
      if(!cancellationFor||nativeEvent.cancellationNamespace!==undefined&&nativeEvent.cancellationNamespace!=='operation')throw unavailable();
      return invoke('cancel',{id:cancellationFor},signal);
    },
    status(operationId,signal){
      if(!id(operationId))throw unavailable();
      return invoke('status',{id:operationId},signal);
    }
  });
}
