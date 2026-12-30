const keys=['effect','amplifier','ambient','visible','showIcon'];
const sameMeta=(a,b)=>keys.every(key=>a[key]===b[key]);
export function effectRows(rows,timeKey='durationTicks'){
  if(!Array.isArray(rows)||rows.length>32)throw Error('Effect observation capacity');
  let previous='';
  for(const row of rows){
    if(!row||Object.keys(row).sort().join(',')!==[...keys,timeKey].sort().join(',')||
        typeof row.effect!=='string'||!/^[a-z0-9_.-]+:[a-z0-9_./-]+$/.test(row.effect)||
        row.effect.length>96||row.effect<=previous||!Number.isInteger(row.amplifier)||row.amplifier<0||row.amplifier>255||
        !['ambient','visible','showIcon'].every(key=>typeof row[key]==='boolean')||
        !Number.isSafeInteger(row[timeKey])||row[timeKey]!==-1&&row[timeKey]<=0)
      throw Error('Effect observation unavailable');
    previous=row.effect;
  }
  return rows;
}
export function normalizeEffects(rows,tick){
  effectRows(rows);
  if(!Number.isSafeInteger(tick)||tick<0||tick>2147483647)throw Error('Effect observation tick unavailable');
  return rows.map(row=>Object.fromEntries([...keys.map(key=>[key,row[key]]),
    ['expiryTick',row.durationTicks===-1?-1:tick+row.durationTicks]]));
}
export const sameEffects=(a,b,timeKey='expiryTick')=>a.length===b.length&&a.every((row,index)=>
  sameMeta(row,b[index])&&row[timeKey]===b[index][timeKey]);
export function validateEffectObservation(value){
  if(!value||Object.keys(value).sort().join(',')!=='live,saved,tick')throw Error('Saved effects unavailable');
  normalizeEffects(value.live,value.tick);effectRows(value.saved);
  return value;
}
export function savedEffectsAgree(live,saved,ceiling=saved){
  return live.length===saved.length&&saved.length===ceiling.length&&live.every((row,i)=>
    sameMeta(row,saved[i])&&sameMeta(row,ceiling[i])&&
    (row.durationTicks===-1?saved[i].durationTicks===-1&&ceiling[i].durationTicks===-1:
      saved[i].durationTicks>=row.durationTicks&&saved[i].durationTicks<=ceiling[i].durationTicks));
}
export function expectedEffects(before,operation,args,tick){
  effectRows(before,'expiryTick');
  if(operation==='player.effect.apply'){
    if(before.length>=32)throw Error('Effect observation capacity');
    if(before.some(row=>row.effect===args.effect))throw Error('Effect merging is not qualified; clear the existing effect first');
    return [...before,{effect:args.effect,amplifier:args.amplifier,ambient:false,visible:!args.hideParticles,
      showIcon:true,expiryTick:tick+args.durationSeconds*20}].sort((a,b)=>a.effect<b.effect?-1:a.effect>b.effect?1:0);
  }
  if(operation!=='player.effect.clear')throw Error('Unsupported effect plan');
  return args.effect?before.filter(row=>row.effect!==args.effect):[];
}
