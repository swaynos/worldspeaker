import {currentPoster} from '../discord-admin.mjs';

const snowflake=value=>typeof value==='string'&&/^[1-9]\d{16,19}$/.test(value);
const nonempty=value=>typeof value==='string'&&value.length>0;
const unavailable=()=>new Error('Discord administration authority unavailable');

/**
 * Takes only host-created tool context, never model arguments or parsed messages.
 * No permission grant is cached. Invoke authorize immediately before each handoff.
 * The caller must retain assertCurrent in its synchronous final-effect guard.
 */
export function discordAuthority(context,binding,getDiscord){
  if(!binding||!snowflake(binding.guild)||!snowflake(binding.channel)||!nonempty(binding.account)||
      !nonempty(binding.agent)||typeof getDiscord!=='function')return undefined;
  const captured=Object.freeze({
    agent:binding.agent,account:binding.account,channel:binding.channel,guild:binding.guild,
    sender:context?.requesterSenderId,runId:context?.runId,sessionId:context?.sessionId
  });
  function assertIdentity(){
    if(!context||context.agentId!==captured.agent||context.agentAccountId!==captured.account||
        context.messageChannel!=='discord'||context.nativeChannelId!==captured.channel||
        context.requesterSenderId!==captured.sender||!snowflake(captured.sender)||
        !nonempty(captured.runId)||context.runId!==captured.runId||
        !nonempty(captured.sessionId)||context.sessionId!==captured.sessionId||
        context.backgroundRun!==undefined||
        (context.inputProvenance!==undefined&&context.inputProvenance?.kind!=='external_user')||
        context.memoryFlush!==undefined||context.conversationRecall!==undefined||
        typeof context.assertInvocationCurrent!=='function')throw unavailable();
  }
  function assertCurrent(){
    assertIdentity();
    context.assertInvocationCurrent();
  }
  // Stock tool-plugins.md defines provenance as optional ("when its producer
  // supplied one"). Its absence is not an identity or permission grant: exact
  // native Discord metadata, host invocation authority and fresh REST-verified
  // human posting permission are still mandatory. Explicit internal/foreign or
  // malformed provenance is never accepted.
  // Factories run while tools are being prepared, before an individual tool call
  // owns the host's invocation authority. Check it only inside execute().
  try{assertIdentity()}catch{return undefined}
  return Object.freeze({
    requester:Object.freeze({...captured}),
    assertCurrent,
    async authorize(){
      assertCurrent();
      const permitted=await currentPoster(getDiscord(),captured,captured.sender);
      // A turn can end or be cancelled while Discord REST is in flight.
      assertCurrent();
      if(!permitted)throw unavailable();
    }
  });
}
