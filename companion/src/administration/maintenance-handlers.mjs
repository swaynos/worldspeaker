import {setTimeout} from 'node:timers/promises';
import {validateOperation} from './operation-catalogue.mjs';

const hash=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
const operations=['lifecycle.stop','lifecycle.start','lifecycle.restart','backup.create','backup.verify','backup.restore_isolated'];

/** Typed, fixed-target maintenance. No paths/commands/containers in parameters. */
export function createMaintenanceHandlers({target,snapshots,lifecycle,verifyTimeoutMillis=120000}){
  if(!snapshots||!lifecycle||!Number.isSafeInteger(verifyTimeoutMillis)||verifyTimeoutMillis<1||
      verifyTimeoutMillis>180000)throw Error('Invalid maintenance binding');
  snapshots.assertTarget(target);
  const bound=Object.freeze({...target});
  function runtime(){
    const value=lifecycle.inspect();
    if(JSON.stringify(value?.target)!==JSON.stringify(bound)||typeof value.running!=='boolean'||
        typeof value.ready!=='boolean'||!value.running&&value.ready||typeof value.epoch!=='string'||
        !value.epoch||value.epoch.length>96||!hash(value.configurationRevision))throw Error('Runtime observation unavailable');
    return {running:value.running,ready:value.ready,epoch:value.epoch,configurationRevision:value.configurationRevision};
  }
  function capture(operation,parameters){
    validateOperation(operation,parameters);
    let state;
    if(operation.startsWith('lifecycle.')){
      state={runtime:runtime(),action:operation.slice(10)};
      if(state.action==='start'&&state.runtime.running&&!state.runtime.ready)
        throw Error('Cannot start a runtime with uncertain readiness');
    }else if(operation==='backup.create'){
      const observed=runtime();
      if(observed.running)throw Error('Offline backup requires the managed server stopped');
      state={runtime:observed,source:snapshots.source()};
    }else state={backup:snapshots.verify(parameters.backup)};
    return {target:bound,state:{...state,maintenance:{mode:'service_owned_job',maxQueueMillis:300000}}};
  }
  return Object.fromEntries(operations.map(operation=>[operation,{
    capture(parameters,{assertCurrent}){assertCurrent();return capture(operation,parameters)},
    apply(parameters,{commit,operationId,getEffectDeadline,assertCurrent}){
      return commit(admit=>snapshots.withLock(operationId,()=>{
        const current=capture(operation,parameters);
        return admit(current,()=>{
          if(operation.startsWith('lifecycle.')){
            const action=operation.slice(10),before=current.state.runtime;
            const changed=action==='restart'||(action==='start'?!before.running:before.running);
            if(changed){
              const submitted=lifecycle.act(action,{deadline:getEffectDeadline(),assertCurrent});
              if(submitted&&typeof submitted.then==='function'){
                Promise.resolve(submitted).catch(()=>{});throw Error('Lifecycle submission must be synchronous');
              }
            }
            return {action,changed};
          }
          if(operation==='backup.create')return snapshots.create(current.state.source.id);
          if(operation==='backup.verify')return snapshots.verify(parameters.backup);
          return snapshots.restoreIsolated(parameters.backup,operationId);
        });
      }));
    },
    async verify(parameters,{expected,receipt,assertCurrent,signal}){
      validateOperation(operation,parameters);assertCurrent();
      let observation,verified;
      if(operation.startsWith('lifecycle.')){
        const deadline=performance.now()+verifyTimeoutMillis,before=expected.state.runtime,action=operation.slice(10);
        do{
          assertCurrent();
          try{
            observation=runtime();
            verified=observation.configurationRevision===before.configurationRevision&&
              (action==='stop'?!observation.running:
                observation.running&&observation.ready&&(!receipt.changed||observation.epoch!==before.epoch));
            if(verified)break;
          }catch{verified=false}
          if(performance.now()>=deadline)break;
          await setTimeout(100,undefined,{signal});
        }while(true);
        observation={...observation,scope:'managed_minecraft_lifecycle',action,changed:receipt.changed};
      }else if(operation==='backup.restore_isolated'){
        observation=snapshots.verifyRestore(receipt.restoration,parameters.backup);verified=true;
      }else{
        observation=snapshots.verify(receipt.backup);
        verified=receipt.backup===(operation==='backup.create'?expected.state.source.id:parameters.backup);
      }
      assertCurrent();return {verified:verified===true,target:bound,observation};
    }
  }]));
}
