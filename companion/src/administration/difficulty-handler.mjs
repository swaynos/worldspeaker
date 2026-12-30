import {randomBytes} from 'node:crypto';
import {validateOperation} from './operation-catalogue.mjs';
import {effectDeadline} from './effect-deadline.mjs';
const operation='world.difficulty.set',values=new Set(['peaceful','easy','normal','hard']);
const uuid=value=>typeof value==='string'&&/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(value);
function mutable(state){
  if(state.locked||state.hardcore||state.startupManaged||!state.cachedSettingsCurrent||
      state.difficulty!==state.savedDifficulty||state.difficulty!==state.configuredDifficulty||
      state.locked!==state.savedLocked||state.hardcore!==state.savedHardcore)
    throw Error('Difficulty is locked, externally managed or unsynchronized');
}
export function createDifficultyHandlers({target,transport}){
  if(target?.server!=='VoiceSurvival'||!uuid(target.worldId)||typeof transport!=='function')
    throw Error('Invalid difficulty configuration');
  const bound=Object.freeze({server:target.server,worldId:target.worldId});
  const request=(parameters,extra={})=>({version:1,nonce:randomBytes(16).toString('hex'),target:bound,
    operation,arguments:parameters,...extra});
  function inspect(parameters){
    const result=transport('inspect',request(parameters)),snapshot=result.snapshot,state=snapshot?.state;
    if(result.status!=='observed'||snapshot?.target?.server!==bound.server||snapshot?.target?.worldId!==bound.worldId||
        !uuid(state?.serverEpoch)||state.scope!=='server'||!Number.isSafeInteger(state.revision)||state.revision<0||
        !['difficulty','savedDifficulty','configuredDifficulty'].every(key=>values.has(state[key]))||
        !['locked','hardcore','savedLocked','savedHardcore','startupManaged','cachedSettingsCurrent']
          .every(key=>typeof state[key]==='boolean')||!/^[a-f0-9]{64}$/.test(state.propertiesRevision)||
        !state.dimensions||Object.getPrototypeOf(state.dimensions)!==Object.prototype||
        !Object.hasOwn(state.dimensions,'minecraft:overworld')||Object.keys(state.dimensions).length>32||
        !Object.entries(state.dimensions).every(([key,value])=>/^[a-z0-9_.-]+:[a-z0-9_./-]+$/.test(key)&&values.has(value)))
      throw Error('Difficulty observation unavailable');
    return snapshot;
  }
  return {[operation]:{
    capture(parameters,{assertCurrent}){
      validateOperation(operation,parameters);assertCurrent();
      const snapshot=inspect(parameters);mutable(snapshot.state);return snapshot;
    },
    async apply(parameters,{expected,commit,operationId,getEffectDeadline}){
      validateOperation(operation,parameters);
      if(!/^[a-f0-9]{64}$/.test(operationId??''))throw Error('Invalid difficulty identity');
      return commit(admit=>{
        const current=inspect(parameters);mutable(current.state);
        return admit(current,()=>{
          const result=transport('apply',request(parameters,{expected,operationId,
            admissionDeadline:effectDeadline(getEffectDeadline)}));
          if(!['verified','recorded'].includes(result.status)||result.operationId!==operationId)
            throw Error('Difficulty outcome unknown');
          return {operationId,status:result.status};
        });
      });
    },
    verify(parameters,{expected,receipt,assertCurrent}){
      validateOperation(operation,parameters);assertCurrent();
      const after=inspect(parameters).state,before=expected.state;
      const dimensions=Object.keys(before.dimensions).sort();
      return {verified:['verified','recorded'].includes(receipt?.status)&&before.serverEpoch===after.serverEpoch&&
        before.revision+1===after.revision&&!after.locked&&!after.hardcore&&!after.savedLocked&&!after.savedHardcore&&
        !after.startupManaged&&after.cachedSettingsCurrent&&
        ['difficulty','savedDifficulty','configuredDifficulty'].every(key=>after[key]===parameters.difficulty)&&
        dimensions.join(',')===Object.keys(after.dimensions).sort().join(',')&&
        Object.values(after.dimensions).every(value=>value===parameters.difficulty),
        target:bound,observation:{...after,method:'independent_live_dimensions_level_dat_and_native_properties_reads'}};
    }
  }};
}
