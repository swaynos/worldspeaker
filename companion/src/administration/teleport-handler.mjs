import {randomBytes} from 'node:crypto';
import {isAbsolute} from 'node:path';
import {validateOperation} from './operation-catalogue.mjs';
import {cachedProfile} from './whitelist-handler.mjs';
import {effectDeadline} from './effect-deadline.mjs';

const uuid=value=>typeof value==='string'&&/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(value);
const at=(point,destination)=>point?.dimension===destination.dimension&&
  ['x','y','z'].every(axis=>Number.isFinite(point?.[axis])&&Math.abs(point[axis]-destination[axis])<=0.000001);

export function createTeleportHandlers({target,dataDirectory,transport}){
  if(target?.server!=='VoiceSurvival'||!uuid(target.worldId)||!isAbsolute(dataDirectory)||typeof transport!=='function')
    throw Error('Invalid teleport configuration');
  const bound=Object.freeze({server:target.server,worldId:target.worldId});
  const request=(profile,operation,parameters,extra={})=>({
    version:1,nonce:randomBytes(16).toString('hex'),target:bound,profile,operation,arguments:parameters,...extra
  });
  function inspect(profile,operation,parameters){
    const result=transport('inspect',request(profile,operation,parameters)),state=result.snapshot?.state;
    if(result.status!=='observed'||result.snapshot?.target?.server!==bound.server||
        result.snapshot?.target?.worldId!==bound.worldId||state?.profile?.id!==profile.id||
        state?.profile?.name!==profile.name||!uuid(state?.serverEpoch)||!uuid(state?.playerSession)||
        typeof state?.sourceDimension!=='string'||typeof state?.destination?.dimension!=='string'||
        !['x','y','z'].every(axis=>Number.isFinite(state.destination[axis]))||
        !/^[a-f0-9]{64}$/.test(state.inventoryRevision))throw Error('Teleport observation unavailable');
    if(operation==='player.teleport_to_player'&&
        (!uuid(state.destination.playerId)||!uuid(state.destination.playerSession)))
      throw Error('Destination player unavailable');
    return result;
  }
  return Object.fromEntries(['player.teleport','player.teleport_to_player'].map(operation=>[operation,{
    capture(parameters,{assertCurrent}){
      validateOperation(operation,parameters);assertCurrent();
      return inspect(cachedProfile(dataDirectory,parameters.player),operation,parameters).snapshot;
    },
    async apply(parameters,{expected,commit,operationId,getEffectDeadline}){
      validateOperation(operation,parameters);
      if(!/^[a-f0-9]{64}$/.test(operationId??''))throw Error('Invalid teleport identity');
      return commit(admit=>{
        const profile=cachedProfile(dataDirectory,parameters.player),current=inspect(profile,operation,parameters);
        return admit(current.snapshot,()=>{
          const result=transport('apply',request(profile,operation,parameters,{expected,operationId,
            admissionDeadline:effectDeadline(getEffectDeadline)}));
          if(!['verified','recorded'].includes(result.status)||result.operationId!==operationId)
            throw Error('Teleport outcome unknown');
          return {operationId,status:result.status};
        });
      });
    },
    verify(parameters,{expected,receipt,assertCurrent}){
      validateOperation(operation,parameters);assertCurrent();
      const current=inspect(cachedProfile(dataDirectory,parameters.player),operation,parameters);
      const before=expected.state,after=current.snapshot.state;
      return {verified:['verified','recorded'].includes(receipt?.status)&&
        before.serverEpoch===after.serverEpoch&&before.playerSession===after.playerSession&&
        before.profile.id===after.profile.id&&before.profile.name===after.profile.name&&
        before.inventoryRevision===after.inventoryRevision&&before.gameMode===after.gameMode&&
        at(current.observation?.live,before.destination)&&at(current.observation?.saved,before.destination),
        target:bound,observation:{...current.observation,profile:after.profile,playerSession:after.playerSession,
          method:'live_position_and_independent_saved_NBT_read'}};
    }
  }]));
}
