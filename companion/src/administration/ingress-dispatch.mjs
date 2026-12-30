const snowflake=value=>typeof value==='string'&&/^[1-9]\d{16,19}$/.test(value);
const id=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
function exact(value,keys){
  if(!value||typeof value!=='object'||Array.isArray(value)||
      Object.keys(value).sort().join(',')!==[...keys].sort().join(','))throw Error('Invalid administrative ingress');
}

/**
 * Pinned-mTLS host attestations for NON-EXECUTING journal operations only.
 * This is not a distributed final-effect authorization protocol.
 */
export function createIngressDispatch({executor,journal,binding,now=Date.now}){
  if(!executor||!journal||!snowflake(binding?.guild)||!snowflake(binding?.channel)||typeof now!=='function')
    throw Error('Invalid administrative ingress configuration');
  return async(request,{assertCurrent,signal})=>{
    exact(request,['version','requestId','action','event','authorization','payload']);
    if(request.version!==2||!id(request.requestId)||!['propose','confirm','cancel','status'].includes(request.action))
      throw Error('Unsupported administrative ingress action');
    exact(request.event,['origin','sessionId','runId','slot']);
    const {origin,slot,sessionId,runId}=request.event;
    exact(origin,['platform','guild','channel','sender','message']);
    if(origin.platform!=='discord'||origin.guild!==binding.guild||origin.channel!==binding.channel||
        !['guild','channel','sender','message'].every(k=>snowflake(origin[k]))||
        ![sessionId,runId].every(v=>typeof v==='string'&&v.length>0&&v.length<=256)||
        !Number.isSafeInteger(slot)||slot<0||slot>31)throw Error('Invalid administrative origin');
    exact(request.authorization,['issuedAt','expiresAt']);
    const {issuedAt,expiresAt}=request.authorization;
    if(!Number.isSafeInteger(issuedAt)||!Number.isSafeInteger(expiresAt)||issuedAt<0||
        expiresAt<=issuedAt||expiresAt-issuedAt>5000||typeof assertCurrent!=='function')
      throw Error('Invalid administrative attestation');
    const guard=()=>{
      assertCurrent();
      const current=now();
      if(signal?.aborted||!Number.isSafeInteger(current)||current<issuedAt||current>=expiresAt)
        throw Error('Administrative attestation expired');
    };
    guard();
    const authority={origin,assertCurrent:guard,async authorize(){guard()}};
    const payload=request.payload;
    const owned=operationId=>{
      if(!id(operationId))throw Error('Invalid administrative identity');
      const record=journal.get(operationId);
      if(!['guild','channel','sender'].every(k=>record.origin[k]===origin[k]))throw Error('Administrative requester mismatch');
      return record;
    };
    let record;
    switch(request.action){
      case 'propose':
        exact(payload,['operation','parameters']);
        record=await executor.propose({origin,slot,operation:payload.operation,parameters:payload.parameters},authority,signal);
        break;
      case 'confirm': {
        exact(payload,['id','text']);
        if(typeof payload.text!=='string'||Buffer.byteLength(payload.text)>256)throw Error('Invalid confirmation text');
        const previous=owned(payload.id);
        if(previous.state==='confirmed'&&previous.confirmationEvent===origin.message&&
            confirmationTextMatches(payload.text,'operation',payload.id)){
          record={...previous,duplicate:true};break;
        }
        record=await executor.confirm(payload.id,payload.text,authority,signal);
        break;
      }
      case 'cancel':
        exact(payload,['id']);
        record=owned(payload.id);
        if(record.state==='cancelled')record={...record,duplicate:true};
        else record=await executor.cancel(payload.id,authority,signal);
        break;
      case 'status':
        exact(payload,['id']);record=owned(payload.id);break;
    }
    guard();
    return {version:2,requestId:request.requestId,action:request.action,status:'recorded',
      executionEnabled:false,record};
  };
}
import {confirmationTextMatches} from './conversation-selection.mjs';

