// Pinned disposable worker adapter; no production registration or generic command.
import {execFileSync} from 'node:child_process';
import {existsSync,writeFileSync,realpathSync} from 'node:fs';
import {basename,join} from 'node:path';
import {runMaintenanceWorker} from '../../companion/src/administration/maintenance-worker.mjs';
import {createWorldSaveHandlers} from '../../companion/src/administration/world-save-handler.mjs';
import {dockerWorldMutationTransport} from '../../companion/src/administration/whitelist-handler.mjs';
export function fixtureWorldSave(config){
  const root=realpathSync(config.fixtureRoot);
  if(!basename(root).startsWith('world-save-')||!/^WorldspeakerPlayerFixture-[0-9a-f]{12}$/.test(config.container))
    throw Error('Disposable world-save worker required');
  const base=dockerWorldMutationTransport(config.container,(program,args,options)=>
    execFileSync(program,args,{...options,timeout:150000}));
  const transport=(action,request)=>{
    if(action==='apply'&&process.send){
      writeFileSync(join(root,'last-save-request.json'),JSON.stringify(request),{mode:0o600});
      process.send({type:'maintenance_event',stage:'save_begin'});
    }
    const result=base(action,request);
    if(action==='apply'&&process.send){
      process.send({type:'maintenance_event',stage:'save_effect_done'});
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,existsSync(join(root,'hold-after-save'))?120000:1000);
    }
    return result;
  };
  return createWorldSaveHandlers({target:config.target,transport});
}
if(process.send)await runMaintenanceWorker(import.meta.url,fixtureWorldSave);
