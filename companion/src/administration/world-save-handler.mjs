import {randomBytes} from 'node:crypto';
import {validateOperation} from './operation-catalogue.mjs';
import {effectDeadline} from './effect-deadline.mjs';
const operation='world.save';
const uuid=value=>typeof value==='string'&&/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(value);
const hash=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
const resource=value=>typeof value==='string'&&value.length<=96&&/^[a-z0-9_.-]+:[a-z0-9_./-]+$/.test(value);
function dimensions(value){
  return Array.isArray(value)&&value.length>0&&value.length<=16&&
    value.every((item,index)=>resource(item)&&(index===0||value[index-1]<item));
}
function verifiedWitness(observation,revision,levels){
  return observation?.scope==='server'&&observation.revision===revision&&observation.witnessRevision===revision&&
    observation.hasSaveWitness===true&&observation.nativeFlushReturned===true&&observation.metadataVerified===true&&
    observation.allChunksIndependentlyVerified===false&&dimensions(observation.savedDimensions)&&
    observation.savedDimensions.join(',')===levels.join(',')&&
    Array.isArray(observation.chunkWitnesses)&&observation.chunkWitnesses.length>0&&observation.chunkWitnesses.length<=4&&
    observation.chunkWitnesses.every(row=>resource(row.dimension)&&levels.includes(row.dimension)&&
      Number.isInteger(row.x)&&Math.abs(row.x)<=1875000&&Number.isInteger(row.z)&&Math.abs(row.z)<=1875000&&
      row.verified===true&&hash(row.liveBlockHash)&&row.liveBlockHash===row.savedBlockHash)&&
    new Set(observation.chunkWitnesses.map(row=>row.dimension)).size===observation.chunkWitnesses.length;
}
/** Trusted service worker only; no caller-selected paths, chunks or save flags. */
export function createWorldSaveHandlers({target,transport}){
  if(target?.server!=='VoiceSurvival'||!uuid(target.worldId)||typeof transport!=='function')
    throw Error('Invalid world-save configuration');
  const bound=Object.freeze({server:target.server,worldId:target.worldId});
  const request=(extra={})=>({version:1,nonce:randomBytes(16).toString('hex'),target:bound,operation,arguments:{},...extra});
  function inspect(){
    const result=transport('inspect',request()),snapshot=result.snapshot,state=snapshot?.state;
    if(result.status!=='observed'||snapshot?.target?.server!==bound.server||snapshot?.target?.worldId!==bound.worldId||
        !uuid(state?.serverEpoch)||state.scope!=='server'||!Number.isSafeInteger(state.revision)||state.revision<0||
        !dimensions(state.dimensions)||typeof state.savingEnabled!=='boolean'||
        state.maintenance?.mode!=='service_owned_job'||state.maintenance?.maxQueueMillis!==300000)
      throw Error('World-save observation unavailable');
    return result;
  }
  return {[operation]:{
    capture(parameters,{assertCurrent}){
      validateOperation(operation,parameters);assertCurrent();
      const result=inspect();if(!result.snapshot.state.savingEnabled)throw Error('Saving is disabled; no force override');
      return result.snapshot;
    },
    async apply(parameters,{expected,commit,operationId,getEffectDeadline}){
      validateOperation(operation,parameters);
      if(!hash(operationId))throw Error('Invalid world-save identity');
      return commit(admit=>{
        const current=inspect();if(!current.snapshot.state.savingEnabled)throw Error('Saving disabled');
        return admit(current.snapshot,()=>{
          const result=transport('apply',request({expected,operationId,admissionDeadline:effectDeadline(getEffectDeadline)}));
          if(!['verified','recorded'].includes(result.status)||result.operationId!==operationId||
              !verifiedWitness(result.observation,expected.state.revision+1,expected.state.dimensions))
            throw Error('World-save outcome uncertain; do not replay');
          return {operationId,status:result.status,witness:result.observation};
        });
      });
    },
    verify(parameters,{expected,receipt,assertCurrent}){
      validateOperation(operation,parameters);assertCurrent();
      const current=inspect(),state=current.snapshot.state,revision=expected.state.revision+1;
      const verified=expected.state.serverEpoch===state.serverEpoch&&state.revision===revision&&
        state.dimensions.join(',')===expected.state.dimensions.join(',')&&state.savingEnabled&&
        ['verified','recorded'].includes(receipt?.status)&&
        verifiedWitness(receipt?.witness,revision,expected.state.dimensions)&&
        verifiedWitness(current.observation,revision,expected.state.dimensions)&&
        current.observation.chunkWitnesses.length===receipt.witness.chunkWitnesses.length&&
        current.observation.chunkWitnesses.every((row,index)=>
          ['dimension','x','z','liveBlockHash','savedBlockHash','verified']
            .every(key=>row[key]===receipt.witness.chunkWitnesses[index][key]));
      return {verified:!!verified,target:bound,observation:{...current.observation,
        method:'native_flush_with_independent_saved_metadata_and_read_only_region_block_state_samples',
        scopeLimit:'sampled_block_states_and_spawn_difficulty_metadata_not_every_chunk_or_entity'}};
    }
  }};
}
