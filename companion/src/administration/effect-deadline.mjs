/** Trusted execution metadata, never a model argument or renewable remote grant. */
export function effectDeadline(getEffectDeadline){
  const now=Date.now(),deadline=getEffectDeadline?getEffectDeadline():now+1000;
  if(!Number.isSafeInteger(deadline)||deadline<=now||deadline>now+2000)
    throw Error('Final-effect admission deadline unavailable');
  return deadline;
}
