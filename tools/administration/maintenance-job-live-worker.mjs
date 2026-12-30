// Fixed real-Minecraft worker adapter for the disposable qualification ONLY.
import {execFileSync} from 'node:child_process';
import {realpathSync,existsSync} from 'node:fs';
import {join,basename} from 'node:path';
import {createHash} from 'node:crypto';
import {runMaintenanceWorker} from '../../companion/src/administration/maintenance-worker.mjs';
import {WorldSnapshots} from '../../companion/src/administration/world-snapshots.mjs';
import {createMaintenanceHandlers} from '../../companion/src/administration/maintenance-handlers.mjs';

export function fixtureMaintenance(config){
  const root=realpathSync(config.fixtureRoot),container=config.container;
  if(!basename(root).startsWith('maintenance-jobs-')||!/^WorldspeakerPlayerFixture-[0-9a-f]{12}$/.test(container))
    throw Error('Isolated maintenance worker fixture required');
  const execute=(args,timeout=150000)=>execFileSync('docker',args,
    {encoding:'utf8',timeout,maxBuffer:16384,stdio:['ignore','pipe','pipe']}).trim();
  const sha=value=>createHash('sha256').update(value).digest('hex');
  const lifecycle={
    inspect(){
      const value=JSON.parse(execute(['inspect','--format',
        '{"running":{{.State.Running}},"epoch":{{json .State.StartedAt}},"id":{{json .Id}},"image":{{json .Image}}}',container]));
      let ready=false;
      if(value.running)try{ready=/players online:/.test(execute(['exec',container,'rcon-cli','list'],1500))}catch{}
      return {target:config.target,running:value.running,ready,epoch:value.epoch,
        configurationRevision:sha(JSON.stringify({container,id:value.id,image:value.image}))};
    },
    act(action,{deadline,assertCurrent}){
      assertCurrent();
      if(!['start','stop','restart'].includes(action)||Date.now()>=deadline)throw Error('Fixture lifecycle admission expired');
      if(process.send)process.send({type:'maintenance_event',stage:'lifecycle_begin'});
      execute(action==='start'?['start',container]:[action,'--time','120',container]);
      if(action==='restart'&&existsSync(join(root,'hold-after-restart'))){
        process.send({type:'maintenance_event',stage:'lifecycle_effect_done'});
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,120000);
      }
    }
  };
  const snapshots=new WorldSnapshots({sourceDirectory:join(root,'data'),stateDirectory:config.snapshotDirectory,
    target:config.target,runtimeIdentity:config.runtimeIdentity,
    assertOffline(){if(lifecycle.inspect().running)throw Error('Offline runtime required')}});
  return {handlers:createMaintenanceHandlers({target:config.target,snapshots,lifecycle,verifyTimeoutMillis:120000}),
    snapshots,lifecycle};
}
if(process.send)await runMaintenanceWorker(import.meta.url,config=>fixtureMaintenance(config).handlers);
