import {NativeDiscordEvents} from './native-events.mjs';
import {conversationalAdministrationTools} from './conversation-ingress.mjs';

/**
 * Explicit opt-in for a trusted local store-owning host. Not imported by
 * plugin.mjs, not a distributed backend and not a production activation switch.
 * Registers only non-executing preparation/reply tools; starts no worker.
 */
export function registerConversationalAdministration(api,{enabled=false,receipts,journal,executor,scheduler,eventOptions}={}){
  if(enabled!==true)return;
  const binding=api.pluginConfig;
  const target=scheduler.assertBinding(binding);receipts.assertBinding(binding);
  executor.assertConversationScope(journal,target);
  const events=new NativeDiscordEvents(binding,eventOptions);
  api.on('message_received',(event,context)=>{events.observe(event,context)});
  api.on('agent_end',(event,context)=>{events.end(event,context)});
  api.registerTool({contextVersion:2,create:context=>conversationalAdministrationTools(context,{
    enabled:true,binding,events,receipts,journal,executor,scheduler,
    getDiscord:()=>context.getRuntimeConfig?.()?.channels?.discord??api.config?.channels?.discord
  })},{names:['worldspeaker_admin_propose_operation','worldspeaker_admin_propose_schedule','worldspeaker_admin_native_reply'],
    workspaceAccess:false});
  return events;
}
