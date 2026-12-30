import {readonlyAdministrationTools} from './readonly-tools.mjs';
import {invokeAdministration} from './client.mjs';
import {administrationContextDiagnostic} from './context-diagnostic.mjs';
import {NativeDiscordEvents} from './native-events.mjs';
import {nativeEventDiagnostic} from './native-diagnostic.mjs';

/** Read-only registration only. Never imports mutation ingress or executors. */
export function registerReadonlyAdministration(api,{invoke=invokeAdministration,report=console.info}={}){
  const binding=api.pluginConfig;
  if(!binding?.endpoint)return;
  const events=new NativeDiscordEvents(binding);
  const log=record=>report(JSON.stringify(record));
  api.on('message_received',(event,context)=>{
    const accepted=events.observe(event,context);
    const expectedSession=`agent:${binding.agent}:discord:channel:${binding.channel}`;
    // Scope even field-presence diagnostics to this one configured conversation.
    if(context?.conversationId===binding.channel||context?.sessionKey===expectedSession)
      log(nativeEventDiagnostic(event,context,binding,accepted));
  });
  api.on('agent_end',(event,context)=>{events.end(event,context)});
  api.registerTool({contextVersion:2,create:context=>{
    const tools=readonlyAdministrationTools(context,binding,
      ()=>context.getRuntimeConfig?.()?.channels?.discord??api.config?.channels?.discord,
      request=>invoke(binding,request),
      {resolveNativeEvent:()=>events.resolve(context),report:log});
    log(administrationContextDiagnostic(context,binding,tools?.length??0));
    return tools;
  }},{names:['worldspeaker_admin_status','worldspeaker_admin_players'],workspaceAccess:false,
    promptGuidance:'Use these read-only tools for current VoiceSurvival server health or player lists. Never infer a successful mutation from an observation.'});
}
