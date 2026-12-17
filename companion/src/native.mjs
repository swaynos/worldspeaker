import {validateDraft} from './protocol.ts';
import {openMemory} from './player-memory.mjs';
import {getSessionEntryAsync,deleteSessionEntry} from 'openclaw/plugin-sdk/session-store-runtime';
import {observationTools} from './world-observation.mjs';
import {registerAdmin} from './discord-admin.mjs';
import {loadCard,characterPrompt} from './character-card.mjs';
import {defineChannelPluginEntry,createChannelPluginBase} from 'openclaw/plugin-sdk/channel-core';
import {defineStableChannelIngressIdentity} from 'openclaw/plugin-sdk/channel-ingress-runtime';
import {resolveAgentRoute} from 'openclaw/plugin-sdk/routing';
import {loadStartupConfig,listenerIdentity,conversationScopeAllows} from './startup-config.ts';
import {WorldspeakerTransport,isCurrentAbilityContext,RequestLocalDialogueFailure} from './transport.ts';
import {installedOpenClawVersion,installedCompanionVersion} from './host-version.ts';
import {DEPLOYMENT} from './generated/deployment.ts';
import {createHash} from 'node:crypto';
const id='worldspeaker', accountId='default';
const config={listAccountIds:()=>[accountId],resolveAccount:cfg=>({accountId,...cfg.channels?.worldspeaker}),isConfigured:account=>Boolean(account.configFile)};
const pending=new Map();
let activeMemory;
async function startAccount(c){
 const {cfg,channelRuntime:r,abortSignal}=c;
 const loaded=await loadStartupConfig(c.account.configFile);
 const {binding,companion,server,bearerSecret,configSetSha256,abilityPolicy}=loaded;
 const card=await loadCard(c.account.characterCard,binding.characterId,server.characterDisplayName);
 const host=await installedOpenClawVersion(), version=await installedCompanionVersion();
 if(process.versions.node!==DEPLOYMENT.nodeVersion||host!==DEPLOYMENT.hostVersion||version!==DEPLOYMENT.companionVersion||loaded.personaFile||abortSignal.aborted)throw Error('Unsupported native configuration');
 // The stock gateway supplies no legacy transcript updater. Retain only delivery
 // facts for the next consultation, never notice text or a separate agent run.
 const notices=new Map();
 function playerRoute(epoch){
  const peer=createHash('sha256').update(JSON.stringify([binding.serverId,binding.worldId,binding.characterId,binding.agentId,epoch])).digest('hex');
  const route=resolveAgentRoute({cfg,channel:id,accountId,peer:{kind:'group',id:peer}});
  return {route,peer};
 }
 async function recordNotice(request,notice){
  const player=request.event.playerId;
  const now=performance.now();
  for(const [key,value] of notices)if(value.until<=now)notices.delete(key);
  if(!notices.has(player)&&notices.size>=256)throw Error('Notice capacity reached');
  notices.set(player,{until:now+60000,phase:notice.phase??'acknowledged',requestId:request.requestId});
 }
 const memory=await openMemory(c.account.memoryDirectory,c.account.retentionDays,binding,async epoch=>{
  const {route,peer}=playerRoute(epoch);
  if(route.agentId!==binding.agentId||route.matchedBy!=='binding.account'||route.sessionKey!==`agent:${binding.agentId}:${id}:group:${peer}`)throw Error('Invalid memory route');
  const target={agentId:binding.agentId,sessionKey:route.sessionKey,readConsistency:'latest'};
  const entry=await getSessionEntryAsync(target);
  if(entry&&(!await deleteSessionEntry({...target,expectedSessionId:entry.sessionId,archiveTranscript:true})||await getSessionEntryAsync(target)))throw Error('Memory removal incomplete');
 });
 const transport=new WorldspeakerTransport({...companion,enabled:true,serverEndpoint:server.endpoint,binding,bearerSecret,configSetSha256,abilityPolicy,configurationHandshakeVersion:1},host,version,
 async (request,sendFinal,isLive,discovery,authority)=>{
  const {event}=request,player=event.playerId,messageId=event.eventId;
  if(event.eventOrigin!=="live" || !conversationScopeAllows(server,player))return;
  let lease;
  try{lease=memory.acquire(player)}catch{throw new RequestLocalDialogueFailure('request-refused')}
  try{
  const live=()=>lease.valid()&&!abortSignal.aborted&&isLive()&&isCurrentAbilityContext(authority,{request,binding,audiencePlayerId:player});
  const {route,peer}=playerRoute(lease.epoch);
  if(!live()||route.agentId!==binding.agentId||route.matchedBy!=='binding.account'||route.sessionKey!==`agent:${binding.agentId}:${id}:group:${peer}`||pending.has(route.sessionKey))return;
  const identity=defineStableChannelIngressIdentity({key:'player',normalize:x=>x,sensitivity:'pii'});
  const turn={player,peer,dimension:event.dimension,sky:request.sky,offering:request.offering,agent:binding.agentId,live,failed:false};
  pending.set(route.sessionKey,turn);
  try{
   const channelIngress=await r.inbound.ingress.resolve({channelId:id,accountId,identity,subject:{stableId:player},conversation:{kind:'group',id:peer},contextBinding:{agentId:binding.agentId,sessionKey:route.sessionKey,messageId,nativeChannelId:peer,inboundEventKind:'user_request'},event:{kind:'message',authMode:'inbound',mayPair:false},policy:{dmPolicy:'open',groupPolicy:'open'},allowFrom:['*']});
   if(!live()||channelIngress.ingress.admission!=='dispatch'||channelIngress.ingress.decision!=='allow')return;
   const target=`worldspeaker:${player}`;
   const notice=notices.get(player);
   notices.delete(player);
   const delivery=notice&&notice.until>performance.now() ? `Local waiting notice already sent for the ${notice.requestId===request.requestId?'current':'previous'} request (${notice.phase}). Do not repeat it or answer an earlier request.\n` : '';
   const ctx=r.inbound.buildContext({channel:id,accountId,messageId,timestamp:event.occurredAtUnixMillis,from:`minecraft:${player}`,sender:{id:player,name:event.playerName},conversation:{kind:'group',id:peer,nativeChannelId:peer,routePeer:{kind:'group',id:peer}},route:{agentId:binding.agentId,accountId,routeSessionKey:route.sessionKey,createIfMissing:true},reply:{to:target,nativeChannelId:peer,deliveryTarget:target,sourceReplyDeliveryMode:'direct'},message:{inboundEventKind:'user_request',body:event.text,bodyForAgent:delivery+characterPrompt(card,event.text),commandBody:''},access:{commands:{authorized:false}},channelIngress});
   await r.reply.dispatchReplyWithBufferedBlockDispatcher({cfg,ctx,replyOptions:{
    onPreparedAgentRunStart({runId,transcriptStart}){
     if(!live()||!transcriptStart||!runId||turn.run||turn.candidate!==runId)turn.failed=true;
     else turn.run=runId;
    },onAgentRunTerminalOutcome(outcome){turn.terminal=true;if(outcome!=='completed')turn.failed=true}
   },dispatcherOptions:{onError(){turn.failed=true},async deliver(p,info){
    if(!live()||pending.get(route.sessionKey)!==turn||turn.failed||turn.sent||!turn.run||turn.run!==turn.candidate||info.kind!=='final'||p.isError||!p.text?.trim()||/[\r\n\t]/u.test(p.text))return {visibleReplySent:false};
    turn.sent=true;
    return {visibleReplySent:Boolean(sendFinal(p.text,turn.draft))};
   }}});
  }catch{throw new RequestLocalDialogueFailure("request-refused")}finally{pending.delete(route.sessionKey)}
  }finally{lease.release()}
 },recordNotice,(status,reason)=>c.log?.info?.(`Worldspeaker: ${status} ${reason??""}`));
 const sweep=()=>memory.sweep().catch(()=>c.log?.warn?.('Worldspeaker memory cleanup pending'));
 await sweep();
 const timer=setInterval(sweep,60000);timer.unref();
 activeMemory=memory;
 try{await transport.start(c.account.tlsListenAddress ? await listenerIdentity(loaded.configFile,c.account.tlsListenAddress) : undefined);if(!abortSignal.aborted)await new Promise(resolve=>abortSignal.addEventListener('abort',resolve,{once:true}))}finally{clearInterval(timer);if(activeMemory===memory)activeMemory=undefined;await transport.close();memory.close()}
}
const plugin={...createChannelPluginBase({id,config}),config,capabilities:{chatTypes:['group']},gateway:{apiVersion:2,startAccount}};
export default defineChannelPluginEntry({id,name:'Worldspeaker',description:'Isolated dialogue qualification',plugin,registerFull(api){
 registerAdmin(api,player=>{if(!activeMemory)throw Error("Offline");return activeMemory.forget(player)});
 api.registerTool(ctx=>observationTools(pending,ctx,validateDraft),{names:['worldspeaker_identity','worldspeaker_dimension','worldspeaker_sky','worldspeaker_offering','worldspeaker_draft']});
}});
