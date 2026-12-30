import {bindConversationApprover} from './conversation-admission.mjs';
import {invokeConversationAdmission} from './client.mjs';
import {conversationalAdministrationTools} from './conversation-ingress.mjs';
import {NativeDiscordEvents} from './native-events.mjs';
import {submitRemoteMaintenance,remoteMaintenanceStatus} from './remote-maintenance.mjs';

/** Trusted source adapter. Fixed actions; identities/reply text stay host-owned. */
export function bindRemoteConversation({context,binding,events,getDiscord,maintenanceConsents,invoke=invokeConversationAdmission}){
  const call=async(action,payload,signal)=>{
    const approver=bindConversationApprover({context,binding,events,getDiscord,action,payload});
    const result=await invoke(binding,{approver,signal});
    if(maintenanceConsents&&result?.status==='recorded'&&result.namespace==='operation'&&
        result.record?.parameters?.precondition?.state?.maintenance?.mode==='service_owned_job'&&
        ['confirmed','requested'].includes(result.record.state)){
      return submitRemoteMaintenance({context,binding,events,consents:maintenanceConsents,getDiscord,result,invoke,signal});
    }
    return result;
  };
  return Object.freeze({
    proposeOperation:(args,signal)=>call('propose_operation',args,signal),
    proposeSchedule:(args,signal)=>call('propose_schedule',args,signal),
    reply:(args,signal)=>call('reply',args,signal)
  });
}

/** Explicit opt-in only. Deployed plugin.mjs remains read-only and unchanged. */
export function registerRemoteConversation(api,{enabled=false,invoke=invokeConversationAdmission,eventOptions,maintenanceConsents}={}){
  if(enabled!==true)return;
  const binding=api.pluginConfig;
  if(!binding?.endpoint)throw Error('Remote conversation endpoint required');
  const events=new NativeDiscordEvents(binding,eventOptions);
  api.on('message_received',(event,context)=>{events.observe(event,context)});
  api.on('agent_end',(event,context)=>{events.end(event,context)});
  api.registerTool({contextVersion:2,create:context=>{
    const getDiscord=()=>context.getRuntimeConfig?.()?.channels?.discord??api.config?.channels?.discord;
    const tools=conversationalAdministrationTools(context,{enabled:true,binding,getDiscord,
      createIngress:()=>bindRemoteConversation({context,binding,events,getDiscord,invoke,maintenanceConsents})});
    if(!tools||!maintenanceConsents)return tools;
    return [...tools,{
      name:'worldspeaker_admin_maintenance_status',label:'Observe a VoiceSurvival maintenance job.',
      description:'Read durable maintenance job status. Does not submit, replay or reconcile work.',
      parameters:{type:'object',properties:{job:{type:'string',pattern:'^[a-f0-9]{64}$'}},
        required:['job'],additionalProperties:false},
      async execute(callId,args,signal){
        if(typeof callId!=='string'||!callId.length||signal?.aborted||!args||
            Object.getPrototypeOf(args)!==Object.prototype||Reflect.ownKeys(args).join(',')!=='job'||
            !Object.getOwnPropertyDescriptor(args,'job')?.enumerable||
            !Object.hasOwn(Object.getOwnPropertyDescriptor(args,'job'),'value'))throw Error('Invalid maintenance status request');
        const result=await remoteMaintenanceStatus({context,binding,events,getDiscord,job:args.job,invoke,signal});
        return {content:[{type:'text',text:JSON.stringify(result)}],details:result};
      }
    }];
  }},{names:['worldspeaker_admin_propose_operation','worldspeaker_admin_propose_schedule','worldspeaker_admin_native_reply',
    ...(maintenanceConsents?['worldspeaker_admin_maintenance_status']:[])],
    workspaceAccess:false});
  return events;
}
