import {createHash} from 'node:crypto';
import {validateOperation} from './operation-catalogue.mjs';

export const conversationId=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
export const conversationWireVersion=2;
const snowflake=value=>typeof value==='string'&&/^[1-9]\d{16,19}$/.test(value);
const text=value=>typeof value==='string'&&value.length>0&&value.length<=256;
export function conversationExact(value,keys){
  if(!value||Object.getPrototypeOf(value)!==Object.prototype||
      Reflect.ownKeys(value).sort().join(',')!==[...keys].sort().join(','))throw Error('Invalid conversation frame');
  for(const key of keys){
    const descriptor=Object.getOwnPropertyDescriptor(value,key);
    if(!descriptor?.enumerable||!Object.hasOwn(descriptor,'value'))throw Error('Invalid conversation frame');
  }
}
function canonical(value,depth=0){
  if(depth>12)throw Error('Conversation frame nesting limit');
  if(value===null||typeof value==='string'||typeof value==='boolean'||typeof value==='number'&&Number.isFinite(value))return value;
  if(Array.isArray(value))return value.map(v=>canonical(v,depth+1));
  if(!value||Object.getPrototypeOf(value)!==Object.prototype)throw Error('Invalid conversation value');
  const result={};
  for(const key of Reflect.ownKeys(value).sort()){
    const d=Object.getOwnPropertyDescriptor(value,key);
    if(typeof key!=='string'||!d.enumerable||!Object.hasOwn(d,'value')||
        ['__proto__','constructor','prototype'].includes(key))throw Error('Invalid conversation value');
    result[key]=canonical(d.value,depth+1);
  }
  return result;
}
export const conversationDigest=value=>createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex');
export const conversationSource=binding=>Object.fromEntries(['agent','account','guild','channel'].map(k=>[k,binding[k]]));

export function validateConversationStart(start,binding){
  conversationExact(start,['version','type','source','event','action','payload','requestId']);
  conversationExact(start.source,['agent','account','guild','channel']);
  conversationExact(start.event,['origin','runId','sessionId','slot','text']);
  conversationExact(start.event.origin,['platform','guild','channel','sender','message']);
  const {origin,runId,sessionId,slot,text:nativeText}=start.event;
  if(start.version!==conversationWireVersion||start.type!=='conversation_start'||!conversationId(start.requestId)||
      conversationDigest(start.source)!==conversationDigest(conversationSource(binding))||
      !['agent','account'].every(k=>text(start.source[k]))||!text(runId)||!text(sessionId)||slot!==0||
      typeof nativeText!=='string'||Buffer.byteLength(nativeText)>4096||
      origin.platform!=='discord'||origin.guild!==binding.guild||origin.channel!==binding.channel||
      !['guild','channel','sender','message'].every(k=>snowflake(origin[k])))throw Error('Invalid conversation origin');
  const {requestId,...body}=start;
  if(requestId!==conversationDigest(body))throw Error('Conversation request binding mismatch');
  if(['reply','maintenance_submit'].includes(start.action))conversationExact(start.payload,[]);
  else if(start.action==='maintenance_status'){
    conversationExact(start.payload,['job']);
    if(!conversationId(start.payload.job))throw Error('Invalid maintenance job identity');
  }
  else if(['propose_operation','propose_schedule'].includes(start.action)){
    conversationExact(start.payload,start.action==='propose_schedule'?['operation','parameters','timing']:['operation','parameters']);
    validateOperation(start.payload.operation,start.payload.parameters);
    if(start.action==='propose_schedule'){
      conversationExact(start.payload.timing,['startAt','repeatEveryMillis','maxOccurrences']);
      if(!Object.values(start.payload.timing).every(Number.isSafeInteger))throw Error('Invalid explicit UTC timing');
    }
  }else throw Error('Unsupported conversation action');
  if(Buffer.byteLength(JSON.stringify(start))>12000)throw Error('Conversation request limit');
  return start;
}
