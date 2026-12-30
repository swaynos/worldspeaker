import {randomBytes} from 'node:crypto';
import {validateOperation} from './operation-catalogue.mjs';
import {effectDeadline} from './effect-deadline.mjs';
const uuid=value=>typeof value==='string'&&/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(value);
const operation='world.gamerule.set';

export function createGameruleHandlers({target,transport}){
  if(target?.server!=='VoiceSurvival'||!uuid(target.worldId)||typeof transport!=='function')
    throw Error('Invalid gamerule configuration');
  const bound=Object.freeze({server:target.server,worldId:target.worldId});
  const request=(parameters,extra={})=>({
    version:1,nonce:randomBytes(16).toString('hex'),target:bound,operation,arguments:parameters,...extra
  });
  function inspect(parameters){
    const result=transport('inspect',request(parameters)),snapshot=result.snapshot,state=snapshot?.state;
    const canonical=parameters.rule.includes(':')?parameters.rule:'minecraft:'+parameters.rule;
    if(result.status!=='observed'||snapshot?.target?.server!==bound.server||
        snapshot?.target?.worldId!==bound.worldId||!uuid(state?.serverEpoch)||state?.scope!=='server'||
        state?.rule!==canonical||!Number.isSafeInteger(state?.revision)||state.revision<0||
        !['boolean','integer'].includes(state.type)||typeof state.persisted!=='boolean')
      throw Error('Gamerule observation unavailable');
    const valid=value=>state.type==='boolean'?typeof value==='boolean':
      Number.isSafeInteger(value)&&value>=-2147483648&&value<=2147483647;
    if(!valid(state.value)||(state.persisted&&!valid(state.savedValue))||
        (state.type==='boolean')!==(typeof parameters.value==='boolean'))
      throw Error('Gamerule value unavailable');
    return snapshot;
  }
  return {[operation]:{
    capture(parameters,{assertCurrent}){
      validateOperation(operation,parameters);assertCurrent();return inspect(parameters);
    },
    async apply(parameters,{expected,commit,operationId,getEffectDeadline}){
      validateOperation(operation,parameters);
      if(!/^[a-f0-9]{64}$/.test(operationId??''))throw Error('Invalid gamerule operation identity');
      return commit(admit=>{
        const current=inspect(parameters);
        return admit(current,()=>{
          const result=transport('apply',request(parameters,{expected,operationId,
            admissionDeadline:effectDeadline(getEffectDeadline)}));
          if(!['verified','recorded'].includes(result.status)||result.operationId!==operationId)
            throw Error('Gamerule outcome unknown');
          return {operationId,status:result.status};
        });
      });
    },
    verify(parameters,{expected,receipt,assertCurrent}){
      validateOperation(operation,parameters);assertCurrent();
      const after=inspect(parameters).state,before=expected.state;
      return {verified:['verified','recorded'].includes(receipt?.status)&&
        before.serverEpoch===after.serverEpoch&&before.rule===after.rule&&before.type===after.type&&
        before.revision+1===after.revision&&after.value===parameters.value&&after.persisted&&
        after.savedValue===parameters.value,target:bound,
        observation:{...after,method:'independent_live_and_saved_gamerule_codec_reads'}};
    }
  }};
}
