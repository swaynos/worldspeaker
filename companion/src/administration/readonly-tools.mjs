import {discordAuthority} from './discord-authority.mjs';
import {createHash} from 'node:crypto';
import {nativeEventHash} from './native-diagnostic.mjs';

const definitions=[
  ['worldspeaker_admin_status','Read current VoiceSurvival service status. This does not prove Minecraft or Zeus readiness.','server.status'],
  ['worldspeaker_admin_players','Read the currently online players from VoiceSurvival Minecraft.','players.list']
];

/** The operation and requester are never selectable through model arguments. */
export function readonlyAdministrationTools(context,binding,getDiscord,invoke,{resolveNativeEvent,report=()=>{}}={}){
  const authority=discordAuthority(context,binding,getDiscord);
  if(!authority)return null;
  return definitions.map(([name,description,operation])=>({
    name,label:description,description,
    parameters:{type:'object',properties:{},additionalProperties:false},
    async execute(callId,args,signal){
      if(!args||typeof args!=='object'||Array.isArray(args)||Object.keys(args).length||
          typeof callId!=='string'||!callId.length||signal?.aborted)throw Error('Administration request unavailable');
      const requestId=createHash('sha256').update(JSON.stringify([authority.requester.sessionId,authority.requester.runId,callId])).digest('hex');
      let native;
      const diagnostic=(stage,extra={})=>report({event:'WS-ADMIN-READ-v1',stage,operation,requestId,
        eventHash:native?nativeEventHash(native.runId,context.sessionKey,native.origin.message):null,...extra});
      diagnostic('invoked');
      if(resolveNativeEvent){
        try{native=resolveNativeEvent();native.assertCurrent()}
        catch{diagnostic('native_unavailable');throw Error('Native Discord event unavailable')}
        diagnostic('native_resolved');
      }
      const assertCurrent=()=>{authority.assertCurrent();native?.assertCurrent()};
      assertCurrent();
      await authority.authorize();
      if(signal?.aborted)throw Error('Administration request cancelled');
      assertCurrent();
      diagnostic('permission_verified');
      const result=await invoke({operation,callId,requester:authority.requester,signal,
        assertCurrent});
      assertCurrent();
      if(signal?.aborted)throw Error('Administration request cancelled');
      diagnostic('backend_result',{verified:result?.status==='verified',
        responseMatches:result?.requestId===requestId&&result?.operation===operation});
      return {content:[{type:'text',text:JSON.stringify(result)}],details:result};
    }
  }));
}
