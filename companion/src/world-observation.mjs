// No caller-selected target. Only host-provided metadata and the active transport lease are authoritative.
export function observationTools(pending, ctx) {
  const { sessionKey, runId } = ctx;
  const turn = pending.get(sessionKey);
  if (!turn) return null;
  const eligible = () => pending.get(sessionKey) === turn && turn.live() &&
    !turn.failed && !turn.sent && !turn.terminal && !ctx.backgroundRun && !ctx.memoryFlush &&
    !ctx.conversationRecall && ctx.sessionKey === sessionKey && ctx.agentId === turn.agent &&
    ctx.requesterSenderId === turn.player && ctx.nativeChannelId === turn.peer &&
    ctx.messageChannel === 'worldspeaker' && ctx.agentAccountId === 'default' &&
    typeof runId === 'string' && runId.length > 0 && ctx.runId === runId &&
    (!turn.candidate || turn.candidate === runId);
  if (!eligible()) {
    turn.failed = true;
    return null;
  }
  turn.candidate = runId;
  function tool(name, description, read) {
    return { name, label: description, description,
      parameters: {type:'object', properties:{}, additionalProperties:false},
      async execute(_call, args, signal) {
        if (!eligible() || turn.run !== runId || signal?.aborted || !args ||
            typeof args !== 'object' || Array.isArray(args) || Object.keys(args).length) throw Error('Observation unavailable');
        const text = read();
        if (!eligible() || signal?.aborted) throw Error('Observation unavailable');
        return {content:[{type:'text',text}],details:{}};
      }
    };
  }
  return [tool('worldspeaker_identity','Check whether this consultation is active.',()=> 'Active consultation'),
    tool('worldspeaker_dimension','Read only the requesting player’s dimension at message capture, not their current location.',()=>{
      if (turn.observed) throw Error('Observation unavailable');
      turn.observed = true;
      return JSON.stringify({dimension:turn.dimension,asOf:'request_capture'});
    })];
}
