const id=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
const namespaces=new Set(['operation','schedule','maintenance']);
const bareConfirm=/^(?:yes|confirm|proceed|yes,? proceed)[.!]?$/i;
const bareCancel=/^cancel[.!]?$/i;
export const isConversationReply=text=>typeof text==='string'&&(bareConfirm.test(text.trim())||
  bareCancel.test(text.trim())||/^(confirm|cancel) (?:(operation|schedule|maintenance) )?[a-f0-9]{64}$/i.test(text.trim()));

export function confirmationTextMatches(text,namespace,identity){
  if(typeof text!=='string'||!namespaces.has(namespace)||!id(identity))return false;
  const value=text.trim().toLowerCase();
  return bareConfirm.test(value)||value===`confirm ${identity}`||value===`confirm ${namespace} ${identity}`;
}

/** Selection from one complete host-owned snapshot, never model arguments. */
export function selectConversationAction(text,records,now){
  if(typeof text!=='string'||!Array.isArray(records)||records.length>256)throw Error('Conversation selection unavailable');
  const value=text.trim().toLowerCase();
  const explicit=/^(confirm|cancel) (?:(operation|schedule|maintenance) )?([a-f0-9]{64})$/.exec(value);
  const action=explicit?.[1]??(bareConfirm.test(value)?'confirm':bareCancel.test(value)?'cancel':undefined);
  if(!action)return undefined;
  const candidates=records.filter(record=>{
    const namespace=record.namespace??'operation';
    if(!namespaces.has(namespace)||!id(record.id))throw Error('Conversation selection unavailable');
    if(explicit&&(record.id!==explicit[3]||explicit[2]&&namespace!==explicit[2]))return false;
    if(action==='confirm')return record.state==='awaiting_confirmation'&&
      Number.isSafeInteger(record.expires)&&record.expires>now;
    return (namespace==='maintenance'?['queued','claimed','admitted','cancel_requested','unknown']:
      namespace==='schedule'?['awaiting_confirmation','active','paused']:
      ['requested','awaiting_confirmation','confirmed']).includes(record.state);
  });
  return candidates.length===1?Object.freeze({action,namespace:candidates[0].namespace??'operation',id:candidates[0].id}):undefined;
}
