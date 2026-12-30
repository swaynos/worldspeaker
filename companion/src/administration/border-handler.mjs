import {randomBytes} from 'node:crypto';
import {validateOperation} from './operation-catalogue.mjs';
import {effectDeadline} from './effect-deadline.mjs';
const operation='world.border.set',metadata=['centerX','centerZ','damagePerBlock','safeZone','warningBlocks','warningTime'];
const uuid=value=>typeof value==='string'&&/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(value);
const near=(a,b,tolerance=0.00001)=>Math.abs(a-b)<=tolerance;
function settings(value){
  if(!value||Object.getPrototypeOf(value)!==Object.prototype||
      Object.keys(value).sort().join(',')!==[...metadata,'size','remainingTicks','target'].sort().join(',')||
      !metadata.every(key=>Number.isFinite(value[key]))||Math.abs(value.centerX)>29999984||Math.abs(value.centerZ)>29999984||
      value.damagePerBlock<0||value.safeZone<0||
      !['warningBlocks','warningTime'].every(key=>Number.isInteger(value[key])&&value[key]>=0&&value[key]<=2147483647)||
      !['size','target'].every(key=>Number.isFinite(value[key])&&value[key]>=1&&value[key]<=59999968)||
      !Number.isSafeInteger(value.remainingTicks)||value.remainingTicks<0)
    throw Error('Border settings unavailable');
  return value;
}
const sameMeta=(a,b)=>metadata.every(key=>a[key]===b[key]);
const sameSettings=(a,b)=>sameMeta(a,b)&&a.size===b.size&&a.target===b.target&&a.remainingTicks===b.remainingTicks;
const sameOthers=(a,b)=>Object.keys(a).sort().join(',')===Object.keys(b).sort().join(',')&&
  Object.keys(a).every(key=>a[key]===b[key]);
function stationary(state,parameters){
  if(state.live.remainingTicks!==0||!sameSettings(state.live,state.saved))
    throw Error('Active or unsaved border; transition replacement is not qualified');
  const radius=parameters.diameter/2;
  if(Math.abs(state.live.centerX)+radius>state.absoluteMaxSize||Math.abs(state.live.centerZ)+radius>state.absoluteMaxSize)
    throw Error('Requested border would be clipped');
}
export function verifiedBorderProgress(before,committed,now,parameters){
  const duration=before.live.size===parameters.diameter?0:parameters.transitionSeconds*20;
  if(committed.revision!==before.revision+1||now.revision!==committed.revision||
      !Number.isSafeInteger(committed.gameTime)||!Number.isSafeInteger(now.gameTime)||now.gameTime<committed.gameTime||
      now.absoluteMaxSize!==before.absoluteMaxSize||committed.absoluteMaxSize!==before.absoluteMaxSize||
      !sameOthers(before.otherRevisions,committed.otherRevisions)||!sameOthers(before.otherRevisions,now.otherRevisions)||
      ![committed.live,committed.saved,now.live,now.saved].every(row=>sameMeta(row,before.live)&&row.target===parameters.diameter)||
      !sameSettings(committed.live,committed.saved))return false;
  if(duration===0)return [committed.live,now.live,now.saved].every(row=>row.remainingTicks===0&&near(row.size,parameters.diameter));
  if(committed.live.remainingTicks!==duration||!near(committed.live.size,before.live.size))return false;
  const elapsed=now.gameTime-committed.gameTime;
  if(Math.abs(now.live.remainingTicks-Math.max(0,duration-elapsed))>1||
      now.saved.remainingTicks<now.live.remainingTicks||now.saved.remainingTicks>duration)return false;
  const step=Math.abs(parameters.diameter-before.live.size)/duration;
  return [now.live,now.saved].every(row=>row.remainingTicks<=duration&&
    (row.remainingTicks===0?near(row.size,parameters.diameter):
      near(row.size,parameters.diameter+(before.live.size-parameters.diameter)*row.remainingTicks/duration,step+0.00001)));
}
export function createBorderHandlers({target,transport}){
  if(target?.server!=='VoiceSurvival'||!uuid(target.worldId)||typeof transport!=='function')throw Error('Invalid border configuration');
  const bound=Object.freeze({server:target.server,worldId:target.worldId});
  const request=(parameters,extra={})=>({version:1,nonce:randomBytes(16).toString('hex'),target:bound,
    operation,arguments:parameters,...extra});
  function inspect(parameters){
    const result=transport('inspect',request(parameters)),snapshot=result.snapshot,state=snapshot?.state,obs=result.observation;
    if(result.status!=='observed'||snapshot?.target?.server!==bound.server||snapshot?.target?.worldId!==bound.worldId||
        !uuid(state?.serverEpoch)||state.scope!=='dimension'||state.dimension!==parameters.dimension||
        !Number.isSafeInteger(state.revision)||state.revision<0||!Number.isInteger(state.absoluteMaxSize)||state.absoluteMaxSize<1||
        !state.otherRevisions||Object.getPrototypeOf(state.otherRevisions)!==Object.prototype||
        Object.keys(state.otherRevisions).length>32||Object.hasOwn(state.otherRevisions,parameters.dimension)||
        !Object.entries(state.otherRevisions).every(([key,value])=>/^[a-z0-9_.-]+:[a-z0-9_./-]+$/.test(key)&&Number.isSafeInteger(value)&&value>=0)||
        !obs||!Number.isSafeInteger(obs.gameTime)||obs.gameTime<0||obs.revision!==state.revision||
        obs.dimension!==state.dimension||obs.absoluteMaxSize!==state.absoluteMaxSize||
        !sameOthers(state.otherRevisions,obs.otherRevisions??{}))
      throw Error('Border observation unavailable');
    for(const value of [state.live,state.saved,obs.live,obs.saved])settings(value);
    if(!sameSettings(state.live,obs.live)||!sameSettings(state.saved,obs.saved))throw Error('Border observation changed');
    return result;
  }
  return {[operation]:{
    capture(parameters,{assertCurrent}){
      validateOperation(operation,parameters);assertCurrent();
      const result=inspect(parameters);stationary(result.snapshot.state,parameters);return result.snapshot;
    },
    async apply(parameters,{expected,commit,operationId,getEffectDeadline}){
      validateOperation(operation,parameters);
      if(!/^[a-f0-9]{64}$/.test(operationId??''))throw Error('Invalid border identity');
      return commit(admit=>{
        const current=inspect(parameters);stationary(current.snapshot.state,parameters);
        return admit(current.snapshot,()=>{
          const result=transport('apply',request(parameters,{expected,operationId,admissionDeadline:effectDeadline(getEffectDeadline)}));
          if(!['verified','recorded'].includes(result.status)||result.operationId!==operationId||!result.observation)
            throw Error('Border outcome unknown');
          return {operationId,status:result.status,observation:result.observation};
        });
      });
    },
    verify(parameters,{expected,receipt,assertCurrent}){
      validateOperation(operation,parameters);assertCurrent();
      const current=inspect(parameters),now=current.observation,committed=receipt?.observation;
      const achieved=committed&&['verified','recorded'].includes(receipt.status)&&
        expected.state.serverEpoch===current.snapshot.state.serverEpoch&&verifiedBorderProgress(expected.state,committed,now,parameters);
      const targetReached=now.live.remainingTicks===0&&near(now.live.size,parameters.diameter);
      return {verified:!!achieved,target:bound,observation:{...now,targetReached,
        phase:targetReached?'at_target':'transition_in_progress',
        persistence:now.saved.remainingTicks===0&&near(now.saved.size,parameters.diameter)?'final_size_saved':'transition_plan_saved',
        method:'independent_dimension_border_saved_codec_and_live_progress_reads'}};
    }
  }};
}
