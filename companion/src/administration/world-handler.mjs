import {randomBytes} from 'node:crypto';
import {validateOperation} from './operation-catalogue.mjs';
import {effectDeadline} from './effect-deadline.mjs';
import {createDifficultyHandlers} from './difficulty-handler.mjs';
import {createWorldSpawnHandlers} from './world-spawn-handler.mjs';
import {createBorderHandlers} from './border-handler.mjs';
import {createWorldSaveHandlers} from './world-save-handler.mjs';
const uuid=value=>typeof value==='string'&&/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(value);

export function createWorldMutationHandlers({target,transport}){
  if(target?.server!=='VoiceSurvival'||!uuid(target.worldId)||typeof transport!=='function')
    throw Error('Invalid world handler configuration');
  const bound=Object.freeze({server:target.server,worldId:target.worldId});
  const request=(operation,parameters,extra={})=>({
    version:1,nonce:randomBytes(16).toString('hex'),target:bound,operation,arguments:parameters,...extra
  });
  function inspect(operation,parameters){
    const result=transport('inspect',request(operation,parameters)),state=result.snapshot?.state,obs=result.observation;
    if(result.status!=='observed'||result.snapshot?.target?.server!==bound.server||
        result.snapshot?.target?.worldId!==bound.worldId||!uuid(state?.serverEpoch)||
        state?.dimension!==parameters.dimension||!Number.isSafeInteger(state?.revision)||state.revision<0||
        !Number.isSafeInteger(obs?.gameTime)||obs.gameTime<0||obs?.revision!==state.revision)
      throw Error('World observation unavailable');
    if(operation==='world.time.set'){
      if(typeof state.clock!=='string'||!Number.isFinite(state.rate)||state.rate<0||
          typeof state.paused!=='boolean'||!Number.isSafeInteger(obs.ticks)||obs.rate!==state.rate||
          obs.paused!==state.paused)throw Error('World clock unavailable');
    }else if(!['clear','rain','thunder'].includes(state.weather)||obs.weather!==state.weather||
        !['clearTicks','rainTicks','thunderTicks'].every(key=>Number.isSafeInteger(obs[key])&&obs[key]>=0))
      throw Error('World weather unavailable');
    return result;
  }
  return {...createWorldSaveHandlers({target,transport}),...createBorderHandlers({target,transport}),
    ...createWorldSpawnHandlers({target,transport}),...createDifficultyHandlers({target,transport}),
    ...Object.fromEntries(['world.time.set','world.weather.set'].map(operation=>[operation,{
    capture(parameters,{assertCurrent}){
      validateOperation(operation,parameters);assertCurrent();return inspect(operation,parameters).snapshot;
    },
    async apply(parameters,{expected,commit,operationId,getEffectDeadline}){
      validateOperation(operation,parameters);
      if(!/^[a-f0-9]{64}$/.test(operationId??''))throw Error('Invalid world operation identity');
      return commit(admit=>{
        const current=inspect(operation,parameters);
        return admit(current.snapshot,()=>{
          const result=transport('apply',request(operation,parameters,{expected,operationId,
            admissionDeadline:effectDeadline(getEffectDeadline)}));
          if(!['verified','recorded'].includes(result.status)||result.operationId!==operationId||!result.observation)
            throw Error('World outcome unknown');
          return {operationId,status:result.status,observation:result.observation};
        });
      });
    },
    verify(parameters,{expected,receipt,assertCurrent}){
      validateOperation(operation,parameters);assertCurrent();
      const current=inspect(operation,parameters),now=current.observation,committed=receipt?.observation;
      let achieved=false;
      if(committed&&Number.isSafeInteger(committed.gameTime)&&committed.gameTime>=0&&
          now.gameTime>=committed.gameTime&&committed.revision===current.snapshot.state.revision){
        if(operation==='world.time.set'){
          const elapsed=now.gameTime-committed.gameTime;
          achieved=expected.state.clock===current.snapshot.state.clock&&
            expected.state.rate===now.rate&&expected.state.paused===now.paused&&
            committed.ticks===parameters.ticks&&committed.rate===now.rate&&committed.paused===now.paused&&
            Math.abs(now.ticks-(committed.ticks+elapsed*(committed.paused?0:committed.rate)))<=1;
        }else{
          const key=parameters.weather==='clear'?'clearTicks':'rainTicks',duration=(parameters.durationSeconds??300)*20;
          achieved=committed.weather===parameters.weather&&now.weather===parameters.weather&&
            committed[key]===duration&&now[key]<=duration&&
            now[key]>=Math.max(0,duration-(now.gameTime-committed.gameTime)-1);
        }
      }
      return {verified:expected.state.serverEpoch===current.snapshot.state.serverEpoch&&
        ['verified','recorded'].includes(receipt?.status)&&achieved,target:bound,
        observation:{...now,dimension:parameters.dimension,clock:current.snapshot.state.clock??null,
          method:'independent_live_world_read_with_revision_guard'}};
    }
  }]))};
}
