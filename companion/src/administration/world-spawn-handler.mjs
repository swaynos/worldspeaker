import {randomBytes} from 'node:crypto';
import {validateOperation} from './operation-catalogue.mjs';
import {effectDeadline} from './effect-deadline.mjs';
import {validateRespawn} from './spawn-plan.mjs';
const operation='world.spawn.set';
const uuid=value=>typeof value==='string'&&/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(value);
export function validateWorldSpawn(value){
  if(!value||Object.getPrototypeOf(value)!==Object.prototype||
      Object.keys(value).sort().join(',')!=='dimension,pitch,x,y,yaw,z')throw Error('World spawn observation unavailable');
  validateRespawn({configured:true,forced:true,...value});return value;
}
export function desiredWorldSpawn({dimension,position}){
  return validateWorldSpawn({dimension,...position,yaw:0,pitch:0});
}
export function sameWorldSpawn(a,b){
  validateWorldSpawn(a);validateWorldSpawn(b);
  return ['dimension','x','y','z','yaw','pitch'].every(key=>a[key]===b[key]);
}
function synchronized(state){
  if(!sameWorldSpawn(state.configuredSpawn,state.effectiveSpawn)||!sameWorldSpawn(state.configuredSpawn,state.savedSpawn))
    throw Error('World spawn baseline is unsynchronized or adjusted');
}
export function createWorldSpawnHandlers({target,transport}){
  if(target?.server!=='VoiceSurvival'||!uuid(target.worldId)||typeof transport!=='function')
    throw Error('Invalid world spawn configuration');
  const bound=Object.freeze({server:target.server,worldId:target.worldId});
  const request=(parameters,extra={})=>({version:1,nonce:randomBytes(16).toString('hex'),target:bound,
    operation,arguments:parameters,...extra});
  function inspect(parameters){
    const result=transport('inspect',request(parameters)),snapshot=result.snapshot,state=snapshot?.state;
    if(result.status!=='observed'||snapshot?.target?.server!==bound.server||snapshot?.target?.worldId!==bound.worldId||
        !uuid(state?.serverEpoch)||state.scope!=='server'||!Number.isSafeInteger(state.revision)||state.revision<0)
      throw Error('World spawn observation unavailable');
    for(const key of ['spawnDestination','configuredSpawn','effectiveSpawn','savedSpawn'])validateWorldSpawn(state[key]);
    if(!sameWorldSpawn(state.spawnDestination,desiredWorldSpawn(parameters)))throw Error('World spawn destination mismatch');
    return snapshot;
  }
  return {[operation]:{
    capture(parameters,{assertCurrent}){
      validateOperation(operation,parameters);assertCurrent();
      const snapshot=inspect(parameters);synchronized(snapshot.state);return snapshot;
    },
    async apply(parameters,{expected,commit,operationId,getEffectDeadline}){
      validateOperation(operation,parameters);
      if(!/^[a-f0-9]{64}$/.test(operationId??''))throw Error('Invalid world spawn identity');
      return commit(admit=>{
        const current=inspect(parameters);synchronized(current.state);
        return admit(current,()=>{
          const result=transport('apply',request(parameters,{expected,operationId,
            admissionDeadline:effectDeadline(getEffectDeadline)}));
          if(!['verified','recorded'].includes(result.status)||result.operationId!==operationId)
            throw Error('World spawn outcome unknown');
          return {operationId,status:result.status};
        });
      });
    },
    verify(parameters,{expected,receipt,assertCurrent}){
      validateOperation(operation,parameters);assertCurrent();
      const after=inspect(parameters).state,before=expected.state,wanted=desiredWorldSpawn(parameters);
      const expectedRevision=before.revision+(sameWorldSpawn(before.configuredSpawn,wanted)?0:1);
      return {verified:['verified','recorded'].includes(receipt?.status)&&before.serverEpoch===after.serverEpoch&&
        after.revision===expectedRevision&&
        ['configuredSpawn','effectiveSpawn','savedSpawn'].every(key=>sameWorldSpawn(after[key],wanted)),
        target:bound,observation:{...after,method:'independent_configured_effective_and_saved_world_spawn_codec_reads'}};
    }
  }};
}
