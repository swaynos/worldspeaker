import {bindConversationApprover} from './conversation-admission.mjs';
import {invokeConversationAdmission} from './client.mjs';

/** Native trusted source API only; no model-supplied requester or submit ID. */
export async function submitRemoteMaintenance({context,binding,events,consents,getDiscord,result,
  invoke=invokeConversationAdmission,signal}){
  await consents.register({context,events,result});
  const approver=bindConversationApprover({context,binding,events,getDiscord,action:'maintenance_submit',payload:{}});
  return invoke(binding,{approver,signal});
}
export function remoteMaintenanceStatus({context,binding,events,getDiscord,job,invoke=invokeConversationAdmission,signal}){
  const approver=bindConversationApprover({context,binding,events,getDiscord,action:'maintenance_status',payload:{job}});
  return invoke(binding,{approver,signal});
}
