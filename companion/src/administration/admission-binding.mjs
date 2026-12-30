import {createHash} from 'node:crypto';
function canonical(value,depth=0){
  if(depth>12)throw Error('Admission nesting limit');
  if(value===null||typeof value==='string'||typeof value==='boolean'||typeof value==='number'&&Number.isFinite(value))return value;
  if(Array.isArray(value))return value.map(v=>canonical(v,depth+1));
  if(!value||Object.getPrototypeOf(value)!==Object.prototype)throw Error('Invalid admission value');
  return Object.fromEntries(Object.keys(value).sort().map(k=>[k,canonical(value[k],depth+1)]));
}
/** Binding only; operation validation remains the executor/approver's policy. */
export function executionBinding(record){
  if(!record||typeof record.id!=='string'||!/^[a-f0-9]{64}$/.test(record.id))
    throw Error('Invalid execution record');
  return createHash('sha256').update(JSON.stringify(canonical({
    id:record.id,origin:record.origin,operation:record.operation,parameters:record.parameters,
    confirmationEvent:record.confirmationEvent,expires:record.expires
  }))).digest('hex');
}
