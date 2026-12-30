// Test-only pinned worker; never registered or packaged for production.
import {writeFileSync,existsSync} from 'node:fs';
import {setTimeout} from 'node:timers/promises';
import {runMaintenanceWorker} from '../../companion/src/administration/maintenance-worker.mjs';

async function gate(path,signal){
  for(let count=0;count<500;count++){
    if(existsSync(path))return;
    await setTimeout(10,undefined,{signal});
  }
  throw Error('Fixture gate deadline exceeded');
}
await runMaintenanceWorker(import.meta.url,config=>{
  if(config.perJobEffects)config.effectFile+='-'+process.argv[3];
  const snapshot={target:config.target,state:{value:0,maintenance:{mode:'service_owned_job',maxQueueMillis:300000}}};
  const handler={
    capture(){return snapshot},
    async apply(_args,{commit,signal}){
      if(config.gateBefore){
        process.send({type:'maintenance_event',stage:'queued_before_commit'});
        await gate(config.gateFile,signal);
        process.send({type:'maintenance_event',stage:'queue_released'});
      }
      return commit(admit=>admit(snapshot,()=>{
        process.send({type:'maintenance_event',stage:'effect_begin'});
        if(config.blockMillis)Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,config.blockMillis);
        writeFileSync(config.effectFile,'one effect',{flag:'wx',mode:0o600});return {applied:true};
      }));
    },
    async verify(_args,{signal}){
      if(config.gateAfter){
        process.send({type:'maintenance_event',stage:'effect_written'});
        await gate(config.gateFile,signal);
      }
      return {verified:true,target:config.target,observation:{effectFileExists:existsSync(config.effectFile)}};
    }
  };
  return {'lifecycle.stop':handler,'world.save':handler};
});
