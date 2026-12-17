// No caller-selected target. Only host-provided metadata and the active transport lease are authoritative.
export function observationTools(pending, ctx, validateDraft) {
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
        const details = read();
        const text = details.status ?? JSON.stringify(details);
        if (!eligible() || signal?.aborted) throw Error('Observation unavailable');
        return {content:[{type:'text',text}],details};
      }
    };
  }
  const tools = [tool('worldspeaker_identity','Check whether this consultation is active.',()=> ({status:'Active consultation'})),
    tool('worldspeaker_dimension','Read only the requesting player’s dimension at message capture, not their current location.',()=>{
      if (turn.observed) throw Error('Observation unavailable');
      turn.observed = true;
      return {dimension:turn.dimension,asOf:'request_capture'};
    })];
  if (turn.dimension === 'minecraft:overworld' && typeof turn.sky === 'string' &&
      /^(clear|rain|thunder)_(bright|dark)$/u.test(turn.sky)) {
    const [weather,light] = turn.sky.split('_');
    tools.push(tool('worldspeaker_sky','Read global Overworld weather and outside brightness at dispatch. No local biome or shelter information.',()=>{
      if (turn.skyRead) throw Error('Observation unavailable');
      turn.skyRead = true;
      return {weather,light,asOf:'request_dispatch'};
    }));
  }
  if (turn.offering && turn.offering.playerId===turn.player && turn.offering.dimension===turn.dimension) {
    const captured=structuredClone(turn.offering);
    tools.push(tool('worldspeaker_offering','Read the explicitly assessed world-container offering at request dispatch. Not live inventory. Read this before negotiating. Economic review is only a comparison of the named hypothetical draft; APPROVED is not a container plan, agreement, consent or proof of payment/delivery. A new server-issued agreement and explicit player confirmation remain necessary.',()=>{
      if(turn.offeringRead)throw Error('Observation unavailable');
      turn.offeringRead=true;return structuredClone(captured);
    }));
  }
  if (validateDraft) {
    const item={type:'string',maxLength:96,pattern:'^[a-z0-9_.-]+:[a-z0-9_./-]+$'};
    const count={type:'string',pattern:'^[1-9][0-9]{0,8}$'};
    const properties={intent:{type:'string',enum:['propose','counter']},payment:item,paymentCount:count,reward:item,rewardCount:count};
    tools.push({name:'worldspeaker_draft',label:'Draft exchange',
      description:'At most once for the current player message, propose item terms for independent Minecraft validation. Each later addressed player message permits a new draft, including revised terms in the same conversation. Use registry IDs and decimal counts as strings. A draft does not authorize an exchange. Minecraft must issue exact terms and obtain explicit player confirmation. Never claim approval, consent, collection or delivery.',
      parameters:{type:'object',properties,required:Object.keys(properties),additionalProperties:false},
      async execute(_call,args,signal){
        if(!eligible()||turn.run!==runId||signal?.aborted||turn.draft)throw Error('Draft unavailable');
        const draft=validateDraft(args);
        if(!eligible()||signal?.aborted||turn.draft)throw Error('Draft unavailable');
        turn.draft=draft;
        const status='Nonbinding draft submitted for independent server validation. No items have moved. Minecraft must issue an agreement and obtain explicit player confirmation.';
        return {content:[{type:'text',text:status}],details:{status,authorized:false}};
      }});
  }
  return tools;
}
