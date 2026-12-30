// Pinned 26.3 vanilla XP semantics, with bounded work and exact float32 state.
const f=Math.fround;
export const experienceNeeded=level=>level>=30?112+(level-30)*9:level>=15?37+(level-15)*5:7+level*2;
export function experienceProgress(bits){
  const view=new DataView(new ArrayBuffer(4));view.setUint32(0,bits);return view.getFloat32(0);
}
export function experienceBits(value){
  const view=new DataView(new ArrayBuffer(4));view.setFloat32(0,value);return view.getUint32(0);
}
export function validateExperience(value){
  if(!value||Object.getPrototypeOf(value)!==Object.prototype||
      Object.keys(value).sort().join(',')!=='level,progressBits,total'||
      !Number.isInteger(value.level)||value.level<0||value.level>10000||
      !Number.isInteger(value.total)||value.total<0||value.total>2147483647||
      !Number.isInteger(value.progressBits)||value.progressBits<0||value.progressBits>=1065353216)
    throw Error('Bounded experience observation unavailable');
  return value;
}
export const sameExperience=(a,b)=>a.level===b.level&&a.total===b.total&&a.progressBits===b.progressBits;
export function planExperience(before,operation,{amount,unit}){
  validateExperience(before);
  if(!['player.experience.add','player.experience.set'].includes(operation)||
      !['points','levels'].includes(unit)||!Number.isInteger(amount)||amount<0||amount>100000||
      unit==='levels'&&amount>(operation.endsWith('.add')?1000:10000))throw Error('Experience request outside qualified bounds');
  let {level,total}=before,progress=experienceProgress(before.progressBits);
  if(unit==='levels')level=operation.endsWith('.add')?level+amount:amount;
  else if(operation.endsWith('.set')){
    if(amount>=experienceNeeded(level))throw Error('Experience points must fit the current level');
    progress=f(f(amount)/f(experienceNeeded(level)));
  }else{
    if(total+amount>2147483647)throw Error('Experience total overflow refused');
    total+=amount;
    progress=f(progress+f(f(amount)/f(experienceNeeded(level))));
    for(let steps=0;progress>=1;steps++){
      if(steps>=1000||level>=10000)throw Error('Experience transition outside qualified bounds');
      progress=f(f(progress-1)*f(experienceNeeded(level)));level++;
      progress=f(progress/f(experienceNeeded(level)));
    }
  }
  return validateExperience({level,total,progressBits:experienceBits(progress)});
}
