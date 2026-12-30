import {randomBytes} from 'node:crypto';
import {isAbsolute} from 'node:path';
import {setTimeout} from 'node:timers/promises';
import {validateOperation} from './operation-catalogue.mjs';
import {cachedProfile} from './whitelist-handler.mjs';
import {effectDeadline} from './effect-deadline.mjs';
const uuid=value=>typeof value==='string'&&/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(value);
const operations=['player.kick','player.ban','player.unban','player.operator.grant','player.operator.revoke'];
const reason=parameters=>parameters.reason??'Removed by server administration';

export function createModerationHandlers({target,dataDirectory,transport}){
  if(target?.server!=='VoiceSurvival'||!uuid(target.worldId)||!isAbsolute(dataDirectory)||typeof transport!=='function')
    throw Error('Invalid moderation configuration');
  const bound=Object.freeze({server:target.server,worldId:target.worldId});
  const request=(profile,operation,parameters,extra={})=>({
    version:1,nonce:randomBytes(16).toString('hex'),target:bound,profile,operation,arguments:parameters,...extra
  });
  function inspect(profile,operation,parameters){
    const result=transport('inspect',request(profile,operation,parameters)),state=result.snapshot?.state;
    if(result.status!=='observed'||result.snapshot?.target?.server!==bound.server||
        result.snapshot?.target?.worldId!==bound.worldId||state?.profile?.id!==profile.id||
        state?.profile?.name!==profile.name||!uuid(state?.serverEpoch)||
        !(state?.session===''||uuid(state?.session))||
        !['connected','banned','persistedBan','operator','persistedOperator','operatorBypass','savedOperatorBypass']
          .every(k=>typeof state?.[k]==='boolean')||
        !['operatorLevel','savedOperatorLevel','defaultOperatorLevel'].every(k=>Number.isInteger(state[k])&&state[k]>=-1&&state[k]<=4)||
        !['banRevision','opRevision'].every(k=>/^[a-f0-9]{64}$/.test(state[k]))||
        !['banReason','savedBanReason','banExpires','savedBanExpires'].every(k=>typeof state[k]==='string')||
        (state.connected&&!uuid(state.session)))throw Error('Moderation observation unavailable');
    return result.snapshot;
  }
  function accepted(before,after,operation,parameters){
    const bansSame=before.banRevision===after.banRevision,opsSame=before.opRevision===after.opRevision;
    switch(operation){
      case 'player.kick':return bansSame&&opsSame;
      case 'player.ban':return opsSame&&after.banned&&after.persistedBan&&after.banReason===reason(parameters)&&
        after.savedBanReason===reason(parameters)&&after.banExpires===''&&after.savedBanExpires==='forever';
      case 'player.unban':return opsSame&&!after.banned&&!after.persistedBan;
      case 'player.operator.grant':return bansSame&&after.operator&&after.persistedOperator&&
        after.operatorLevel===before.defaultOperatorLevel&&after.savedOperatorLevel===after.operatorLevel&&
        after.operatorBypass===after.savedOperatorBypass;
      case 'player.operator.revoke':return bansSame&&!after.operator&&!after.persistedOperator;
      default:return false;
    }
  }
  return Object.fromEntries(operations.map(operation=>[operation,{
    capture(parameters,{assertCurrent}){
      validateOperation(operation,parameters);assertCurrent();
      const snapshot=inspect(cachedProfile(dataDirectory,parameters.player),operation,parameters);
      if(operation==='player.kick'&&!snapshot.state.connected)throw Error('Current connected player unavailable');
      return snapshot;
    },
    async apply(parameters,{expected,commit,operationId,getEffectDeadline}){
      validateOperation(operation,parameters);
      if(!/^[a-f0-9]{64}$/.test(operationId??''))throw Error('Invalid moderation operation identity');
      return commit(admit=>{
        const profile=cachedProfile(dataDirectory,parameters.player),current=inspect(profile,operation,parameters);
        return admit(current,()=>{
          const result=transport('apply',request(profile,operation,parameters,{expected,operationId,
            admissionDeadline:effectDeadline(getEffectDeadline)}));
          if(!['verified','recorded','submitted'].includes(result.status)||result.operationId!==operationId)
            throw Error('Moderation outcome unknown');
          return {operationId,status:result.status};
        });
      });
    },
    async verify(parameters,{expected,receipt,assertCurrent,signal}){
      validateOperation(operation,parameters);assertCurrent();
      const profile=cachedProfile(dataDirectory,parameters.player),before=expected.state;
      let after=inspect(profile,operation,parameters).state;
      const disconnectRequired=['player.kick','player.ban'].includes(operation)&&before.connected;
      // A native disconnect can finish after its server-thread admission.
      // Observe it; never send a second disconnect or retry a mutation.
      const deadline=Date.now()+2000;
      while(disconnectRequired&&after.session===before.session&&after.connected&&Date.now()<deadline){
        await setTimeout(50,undefined,{signal});assertCurrent();
        after=inspect(profile,operation,parameters).state;
      }
      assertCurrent();
      return {verified:['verified','recorded','submitted'].includes(receipt?.status)&&
        before.serverEpoch===after.serverEpoch&&accepted(before,after,operation,parameters)&&
        (!disconnectRequired||after.session!==before.session||!after.connected),
        target:bound,observation:{...after,originalSession:before.session,
          method:'independent_native_moderation_and_saved_list_reads'}};
    }
  }]));
}
