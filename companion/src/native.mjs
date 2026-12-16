import {registerAdmin} from './discord-admin.mjs';
import {loadCard,characterPrompt} from './character-card.mjs';
import {defineChannelPluginEntry,createChannelPluginBase} from 'openclaw/plugin-sdk/channel-core';
import {defineStableChannelIngressIdentity} from 'openclaw/plugin-sdk/channel-ingress-runtime';
import {resolveAgentRoute} from 'openclaw/plugin-sdk/routing';
import {loadStartupConfig,listenerIdentity} from './startup-config.ts';
import {WorldspeakerTransport,isCurrentAbilityContext,RequestLocalDialogueFailure} from './transport.ts';
import {installedOpenClawVersion,installedCompanionVersion} from './host-version.ts';
import {DEPLOYMENT} from './generated/deployment.ts';
import {createHash} from 'node:crypto';
const id='worldspeaker', accountId='default';
const config={listAccountIds:()=>[accountId],resolveAccount:cfg=>({accountId,...cfg.channels?.worldspeaker}),isConfigured:account=>Boolean(account.configFile)};
const pending=new Map();
async function startAccount(c){
 const {cfg,channelRuntime:r,abortSignal}=c;
 const loaded=await loadStartupConfig(c.account.configFile);
 const {binding,companion,server,bearerSecret,configSetSha256,abilityPolicy}=loaded;
 const card=await loadCard(c.account.characterCard,binding.characterId,server.characterDisplayName);
 const host=await installedOpenClawVersion(), version=await installedCompanionVersion();
 if(host!==DEPLOYMENT.hostVersion||version!==DEPLOYMENT.companionVersion||loaded.personaFile||abortSignal.aborted)throw Error('Unsupported native configuration');
 const transport=new WorldspeakerTransport({...companion,enabled:true,serverEndpoint:server.endpoint,binding,bearerSecret,configSetSha256,abilityPolicy,configurationHandshakeVersion:1},host,version,
 async (request,sendFinal,isLive,discovery,authority)=>{
  const {event}=request,player=event.playerId,messageId=event.eventId;
  const live=()=>!abortSignal.aborted&&isLive()&&isCurrentAbilityContext(authority,{request,binding,audiencePlayerId:player});
  const peer=createHash('sha256').update(JSON.stringify([binding.serverId,binding.worldId,binding.characterId,card.revision,player])).digest('hex');
  const route=resolveAgentRoute({cfg,channel:id,accountId,peer:{kind:'group',id:peer}});
  if(!live()||route.agentId!==binding.agentId||route.matchedBy!=='binding.account'||route.sessionKey!==`agent:${binding.agentId}:${id}:group:${peer}`||pending.has(route.sessionKey))return;
  const identity=defineStableChannelIngressIdentity({key:'player',normalize:x=>x,sensitivity:'pii'});
  const turn={player,peer,agent:binding.agentId,live,failed:false};
  pending.set(route.sessionKey,turn);
  try{
   const channelIngress=await r.inbound.ingress.resolve({channelId:id,accountId,identity,subject:{stableId:player},conversation:{kind:'group',id:peer},contextBinding:{agentId:binding.agentId,sessionKey:route.sessionKey,messageId,nativeChannelId:peer,inboundEventKind:'user_request'},event:{kind:'message',authMode:'inbound',mayPair:false},policy:{dmPolicy:'open',groupPolicy:'open'},allowFrom:['*']});
   if(!live()||channelIngress.ingress.admission!=='dispatch'||channelIngress.ingress.decision!=='allow')return;
   const target=`worldspeaker:${player}`;
   const ctx=r.inbound.buildContext({channel:id,accountId,messageId,timestamp:event.occurredAtUnixMillis,from:`minecraft:${player}`,sender:{id:player,name:event.playerName},conversation:{kind:'group',id:peer,nativeChannelId:peer,routePeer:{kind:'group',id:peer}},route:{agentId:binding.agentId,accountId,routeSessionKey:route.sessionKey,createIfMissing:true},reply:{to:target,nativeChannelId:peer,deliveryTarget:target,sourceReplyDeliveryMode:'direct'},message:{inboundEventKind:'user_request',body:event.text,bodyForAgent:characterPrompt(card,event.text),commandBody:''},access:{commands:{authorized:false}},channelIngress});
   await r.reply.dispatchReplyWithBufferedBlockDispatcher({cfg,ctx,replyOptions:{
    onPreparedAgentRunStart({runId,transcriptStart}){
     if(!live()||!transcriptStart||!runId||turn.run||turn.candidate!==runId)turn.failed=true;
     else turn.run=runId;
    },onAgentRunTerminalOutcome(outcome){if(outcome!=='completed')turn.failed=true}
   },dispatcherOptions:{onError(){turn.failed=true},async deliver(p,info){
    if(!live()||pending.get(route.sessionKey)!==turn||turn.failed||turn.sent||!turn.run||turn.run!==turn.candidate||info.kind!=='final'||p.isError||!p.text?.trim()||/[\r\n\t]/u.test(p.text))return {visibleReplySent:false};
    turn.sent=true;
    return {visibleReplySent:Boolean(sendFinal(p.text))};
   }}});
  }catch{throw new RequestLocalDialogueFailure("request-refused")}finally{pending.delete(route.sessionKey)}
 },async()=>{throw new RequestLocalDialogueFailure("request-refused")},(status)=>c.log?.info?.(`Worldspeaker: ${status}`));
 try{await transport.start(c.account.tlsListenAddress ? await listenerIdentity(loaded.configFile,c.account.tlsListenAddress) : undefined);if(!abortSignal.aborted)await new Promise(resolve=>abortSignal.addEventListener('abort',resolve,{once:true}))}finally{await transport.close()}
}
const plugin={...createChannelPluginBase({id,config}),config,capabilities:{chatTypes:['group']},gateway:{apiVersion:2,startAccount}};
export default defineChannelPluginEntry({id,name:'Worldspeaker',description:'Isolated dialogue qualification',plugin,registerFull(api){
 registerAdmin(api);
 api.registerTool(ctx=>{
  const turn=pending.get(ctx.sessionKey);
  if(!turn)return null;
  if(!turn.live()||ctx.agentId!==turn.agent||ctx.requesterSenderId!==turn.player||ctx.nativeChannelId!==turn.peer||ctx.messageChannel!==id||ctx.agentAccountId!==accountId||ctx.backgroundRun||ctx.memoryFlush||ctx.conversationRecall||!ctx.runId||(turn.candidate&&turn.candidate!==ctx.runId))turn.failed=true;
  else turn.candidate=ctx.runId;
  if(turn.failed)return null;
  return {name:'worldspeaker_identity',label:'Check consultation',description:'Confirm the current consultation is still active.',parameters:{type:'object',properties:{},additionalProperties:false},async execute(){
   if(pending.get(ctx.sessionKey)!==turn||turn.failed||turn.sent||!turn.live()||turn.run!==ctx.runId)throw Error('inactive');
   return {content:[{type:'text',text:'Active consultation'}],details:{}};
  }};
 },{name:'worldspeaker_identity'});
}});
