// Fixed private qualification adapter for the existing offline snapshot owner.
import {readFileSync,realpathSync,mkdirSync} from 'node:fs';
import {join,basename} from 'node:path';
import {execFileSync} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {WorldSnapshots} from '../../companion/src/administration/world-snapshots.mjs';

const root=realpathSync(process.argv[2]);
if(!basename(root).startsWith('full-set-restoration-'))throw Error('Private full-set fixture required');
const config=JSON.parse(readFileSync(join(root,'fixture.json'),'utf8'));
const source=join(root,'data'),state=join(root,'snapshot-state');
mkdirSync(state,{mode:0o700,recursive:true});
const snapshots=new WorldSnapshots({sourceDirectory:source,stateDirectory:state,
  target:{server:'VoiceSurvival',worldId:config.worldId},runtimeIdentity:config.runtimeIdentity,
  maxBytes:1073741824,maxFiles:20000,maxFileBytes:268435456,
  assertOffline(){
    // An offline file tree is not inferred from a failed RCON request.
    const running=execFileSync('docker',['ps','--filter','volume='+source,'--format','{{.ID}}'],
      {encoding:'utf8',timeout:10000}).trim();
    if(running)throw Error('Fixture source is mounted by a running container');
  }});
const operation=process.argv[3];
let result;
if(operation==='source')result=snapshots.source();
else if(operation==='create'){
  const source=snapshots.source();
  result=snapshots.withLock(randomBytes(32).toString('hex'),()=>{
    const backup=snapshots.create(source.id);
    return {source,backup,verification:snapshots.verify(backup.backup)};
  });
}else if(operation==='restore'){
  const backup=process.argv[4],restoration=randomBytes(32).toString('hex');
  result=snapshots.withLock(restoration,()=>snapshots.restoreIsolated(backup,restoration));
}else if(operation==='verify')result=snapshots.verify(process.argv[4]);
else throw Error('Unsupported qualification action');
console.log(JSON.stringify(result));
