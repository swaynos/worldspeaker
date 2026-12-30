/**
 * No context values, sender IDs, tokens, message text or exception strings.
 * This reports construction-time field availability, not an authorization grant.
 */
export function administrationContextDiagnostic(context,binding,toolCount){
  const present=value=>typeof value==='string'&&value.length>0;
  return {
    event:'WS-ADMIN-CONTEXT-v1',
    agentMatches:present(binding?.agent)&&context?.agentId===binding.agent,
    accountMatches:present(binding?.account)&&context?.agentAccountId===binding.account,
    discord:context?.messageChannel==='discord',
    channelMatches:present(binding?.channel)&&context?.nativeChannelId===binding.channel,
    senderPresent:present(context?.requesterSenderId),
    runPresent:present(context?.runId),
    sessionPresent:present(context?.sessionId),
    externalUser:context?.inputProvenance?.kind==='external_user',
    provenancePresent:context?.inputProvenance!==undefined,
    invocationGuard:typeof context?.assertInvocationCurrent==='function',
    background:context?.backgroundRun!==undefined,
    recall:context?.conversationRecall!==undefined,
    memoryFlush:context?.memoryFlush!==undefined,
    toolCount
  };
}
