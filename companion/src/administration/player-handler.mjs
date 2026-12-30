import {randomBytes} from 'node:crypto';
import {isAbsolute} from 'node:path';
import {validateOperation} from './operation-catalogue.mjs';
import {cachedProfile} from './whitelist-handler.mjs';
import {effectDeadline} from './effect-deadline.mjs';
import {validateExperience,planExperience,sameExperience} from './experience-plan.mjs';
import {effectRows,normalizeEffects,sameEffects,validateEffectObservation,savedEffectsAgree,expectedEffects} from './effect-plan.mjs';
import {validateRespawn,desiredRespawn,sameRespawn,sameSpawnPosition} from './spawn-plan.mjs';

const uuid=value=>typeof value==='string'&&/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(value);
const modes={survival:0,creative:1,adventure:2,spectator:3};
const destructive=operation=>['inventory.remove','inventory.clear'].includes(operation);
const experience=operation=>['player.experience.add','player.experience.set'].includes(operation);
const effect=operation=>['player.effect.apply','player.effect.clear'].includes(operation);

/** Typed live-player handlers. No fixture-player creation or generic RCON command. */
export function createPlayerMutationHandlers({target,dataDirectory,transport}){
  if(target?.server!=='VoiceSurvival'||!uuid(target.worldId)||!isAbsolute(dataDirectory)||typeof transport!=='function')
    throw Error('Invalid player handler configuration');
  const boundTarget=Object.freeze({server:target.server,worldId:target.worldId});
  const effectObservations=new WeakMap();
  const request=(profile,operation,parameters,extra={})=>({
    version:1,nonce:randomBytes(16).toString('hex'),target:boundTarget,profile,operation,arguments:parameters,...extra
  });
  function inspect(profile,operation,parameters){
    const response=transport('inspect',request(profile,operation,parameters));
    const value=response.snapshot,state=value?.state;
    if(response.status!=='observed'||value.target?.server!==boundTarget.server||value.target?.worldId!==boundTarget.worldId||
        state?.profile?.id!==profile.id||state?.profile?.name!==profile.name||
        !uuid(state?.serverEpoch)||!uuid(state?.playerSession)||!Object.hasOwn(modes,state?.gameMode)||
        !/^[a-f0-9]{64}$/.test(state?.inventoryRevision)||
        !Number.isInteger(state?.persistedGameMode)||state.persistedGameMode< -1||state.persistedGameMode>3)
      throw Error('Live player observation unavailable');
    if(['inventory.give','inventory.remove'].includes(operation)&&(state.item!==parameters.item||
        !['matchingCount','capacity','persistedMatchingCount'].every(key=>Number.isSafeInteger(state[key])&&
          state[key]>=(key==='persistedMatchingCount'?-1:0))))throw Error('Live inventory observation unavailable');
    if(destructive(operation)&&(state.inventoryScope!=='main_36'||
        !['mainInventoryRevision','persistedMainInventoryRevision','expectedMainInventoryRevision','otherInventoryRevision']
          .every(key=>typeof state[key]==='string'&&/^[a-f0-9]{64}$/.test(state[key]))))
      throw Error('Persisted inventory observation unavailable');
    if(experience(operation)){
      validateExperience(state.experience);validateExperience(state.persistedExperience);
    }
    if(operation==='player.spawn.set'){
      for(const key of ['respawn','persistedRespawn','spawnDestination'])validateRespawn(state[key]);
      if(!sameRespawn(state.spawnDestination,desiredRespawn(parameters))||
          !sameSpawnPosition(state.spawnSourcePosition,state.spawnSourcePosition))throw Error('Spawn destination observation unavailable');
    }
    if(effect(operation)){
      effectRows(state.effects,'expiryTick');
      const observation=validateEffectObservation(response.observation);
      if(!/^[a-f0-9]{64}$/.test(state.savedEffectsRevision)||
          !sameEffects(state.effects,normalizeEffects(observation.live,observation.tick))||
          !savedEffectsAgree(observation.live,observation.saved))throw Error('Saved effects disagree with live effects');
      effectObservations.set(value,observation);
    }
    return value;
  }
  return Object.fromEntries(['player.gamemode','inventory.give','inventory.remove','inventory.clear',
    'player.experience.add','player.experience.set','player.effect.apply','player.effect.clear','player.spawn.set'].map(operation=>[operation,{
    capture(parameters,{assertCurrent}){
      const plan=validateOperation(operation,parameters);assertCurrent();
      const current=inspect(cachedProfile(dataDirectory,parameters.player),operation,plan.parameters);
      if(operation==='inventory.give'&&current.state.capacity<parameters.count)
        throw Error('Insufficient inventory capacity; no items will be dropped or partially delivered');
      if(operation==='inventory.remove'&&current.state.matchingCount<parameters.count)
        throw Error('Insufficient matching inventory; no partial removal');
      if(destructive(operation)&&current.state.mainInventoryRevision!==current.state.persistedMainInventoryRevision)
        throw Error('Persisted inventory baseline unavailable');
      if(experience(operation)){
        if(!sameExperience(current.state.experience,current.state.persistedExperience))
          throw Error('Persisted experience baseline unavailable');
        planExperience(current.state.experience,operation,plan.parameters);
      }
      if(effect(operation))expectedEffects(current.state.effects,operation,plan.parameters,0);
      if(operation==='player.spawn.set'&&!sameRespawn(current.state.respawn,current.state.persistedRespawn))
        throw Error('Persisted respawn baseline unavailable');
      return current;
    },
    async apply(parameters,{expected,commit,operationId,getEffectDeadline}){
      const plan=validateOperation(operation,parameters);
      if(typeof operationId!=='string'||!/^[a-f0-9]{64}$/.test(operationId))throw Error('Invalid player operation identity');
      return commit(admit=>{
        const profile=cachedProfile(dataDirectory,parameters.player);
        const current=inspect(profile,operation,plan.parameters);
        return admit(current,()=>{
          const result=transport('apply',request(profile,operation,plan.parameters,{operationId,expected,
            admissionDeadline:effectDeadline(getEffectDeadline)}));
          if(!['verified','recorded'].includes(result.status)||result.operationId!==operationId)
            throw Error('Player mutation outcome unknown');
          return {operationId,status:result.status,...effect(operation)?
            {effectObservation:validateEffectObservation(result.observation)}:{}};
        });
      });
    },
    verify(parameters,{expected,receipt,assertCurrent}){
      const plan=validateOperation(operation,parameters);assertCurrent();
      const current=inspect(cachedProfile(dataDirectory,parameters.player),operation,plan.parameters);
      const before=expected.state,after=current.state;
      const samePlayer=before.serverEpoch===after.serverEpoch&&before.playerSession===after.playerSession&&
        before.profile.id===after.profile.id&&before.profile.name===after.profile.name;
      let effectAchieved=false;
      if(effect(operation)){
        const applied=validateEffectObservation(receipt.effectObservation),observed=effectObservations.get(current);
        const planned=expectedEffects(before.effects,operation,plan.parameters,applied.tick);
        effectAchieved=observed.tick>=applied.tick&&sameEffects(planned,normalizeEffects(applied.live,applied.tick))&&
          sameEffects(planned,after.effects)&&sameEffects(applied.live,applied.saved,'durationTicks')&&
          savedEffectsAgree(observed.live,observed.saved,applied.saved)&&
          before.inventoryRevision===after.inventoryRevision&&before.gameMode===after.gameMode;
      }
      const achieved=operation==='player.spawn.set'?
        sameRespawn(desiredRespawn(plan.parameters),after.respawn)&&sameRespawn(after.respawn,after.persistedRespawn)&&
          sameSpawnPosition(before.spawnSourcePosition,after.spawnSourcePosition)&&
          before.inventoryRevision===after.inventoryRevision&&before.gameMode===after.gameMode:
        effect(operation)?effectAchieved:experience(operation)?
        sameExperience(planExperience(before.experience,operation,plan.parameters),after.experience)&&
          sameExperience(after.experience,after.persistedExperience)&&before.inventoryRevision===after.inventoryRevision&&
          before.gameMode===after.gameMode&&before.persistedGameMode===after.persistedGameMode:
        destructive(operation)?
        before.expectedMainInventoryRevision===after.mainInventoryRevision&&
          after.mainInventoryRevision===after.persistedMainInventoryRevision&&
          before.otherInventoryRevision===after.otherInventoryRevision&&
          before.gameMode===after.gameMode&&before.persistedGameMode===after.persistedGameMode:
        operation==='player.gamemode'?
        after.gameMode===parameters.mode&&after.persistedGameMode===modes[parameters.mode]&&
          before.inventoryRevision===after.inventoryRevision:
        after.matchingCount===before.matchingCount+parameters.count&&
          after.persistedMatchingCount===after.matchingCount&&before.gameMode===after.gameMode;
      return {verified:samePlayer&&achieved&&['verified','recorded'].includes(receipt?.status),
        target:boundTarget,observation:{...after,method:'live_player_and_independent_saved_NBT_read'}};
    }
  }]));
}
