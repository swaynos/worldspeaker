import {createHash} from 'node:crypto';
export function nativeEventHash(runId,sessionKey,messageId){
  if(![runId,sessionKey,messageId].every(v=>typeof v==='string'&&v.length>0))return null;
  return createHash('sha256').update(JSON.stringify([runId,sessionKey,messageId])).digest('hex');
}
export function nativeEventDiagnostic(event,context,binding,accepted){
  return {event:'WS-ADMIN-NATIVE-v1',accepted:accepted===true,
    eventHash:nativeEventHash(context?.runId,context?.sessionKey,event?.messageId),
    discord:context?.channelId==='discord',accountMatches:context?.accountId===binding.account,
    channelMatches:context?.conversationId===binding.channel,
    runPresent:typeof context?.runId==='string'&&context.runId.length>0,
    sessionKeyPresent:typeof context?.sessionKey==='string'&&context.sessionKey.length>0,
    messagePresent:typeof event?.messageId==='string'&&event.messageId.length>0,
    senderPresent:typeof event?.senderId==='string'&&event.senderId.length>0,
    threadPresent:event?.threadId!==undefined,
    eventRunMatches:event?.runId===undefined||event.runId===context?.runId,
    eventSessionMatches:event?.sessionKey===undefined||event.sessionKey===context?.sessionKey,
    messageMatches:context?.messageId===undefined||context.messageId===event?.messageId,
    senderMatches:context?.senderId===undefined||context.senderId===event?.senderId};
}
