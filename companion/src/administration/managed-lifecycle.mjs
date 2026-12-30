import {constants,openSync,closeSync,fstatSync,readFileSync,lstatSync,realpathSync} from 'node:fs';
import {dirname,isAbsolute} from 'node:path';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';

const actions=Object.freeze({
  stop:['stop','--timeout','120','minecraft'],
  start:['start','minecraft'],
  restart:['restart','--no-deps','--timeout','120','minecraft']
});

/**
 * Owner-pinned VoiceSurvival manage wrapper. NOT arbitrary process authority.
 * Start retains the existing container environment; this does not recreate it.
 */
export function createManagedLifecycle({manageFile,expectedSha256,readRuntime,enabled=false},execute=execFileSync){
  if(!isAbsolute(manageFile)||!/^[a-f0-9]{64}$/.test(expectedSha256)||typeof readRuntime!=='function'||
      typeof enabled!=='boolean'||typeof execute!=='function')throw Error('Invalid managed lifecycle configuration');
  const parent=dirname(manageFile);
  function pinned(){
    const dir=lstatSync(parent);
    if(!dir.isDirectory()||dir.isSymbolicLink()||realpathSync(parent)!==parent||dir.uid!==process.getuid()||
        (dir.mode&0o077))throw Error('Unsafe lifecycle wrapper directory');
    const fd=openSync(manageFile,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
    try{
      const file=fstatSync(fd);
      if(!file.isFile()||file.uid!==process.getuid()||file.nlink!==1||(file.mode&0o022)||!(file.mode&0o100)||
          file.size>16384||createHash('sha256').update(readFileSync(fd)).digest('hex')!==expectedSha256)
        throw Error('Unqualified lifecycle wrapper');
    }finally{closeSync(fd)}
  }
  pinned();
  return Object.freeze({
    inspect(){pinned();return readRuntime()},
    act(action,{deadline,assertCurrent}){
      if(!enabled||!Object.hasOwn(actions,action)||typeof assertCurrent!=='function')throw Error('Lifecycle action unavailable');
      pinned();assertCurrent();
      if(!Number.isSafeInteger(deadline)||Date.now()>=deadline||deadline>Date.now()+2000)
        throw Error('Lifecycle admission deadline unavailable');
      // Once admitted, completion may outlive the lease. Never issue another
      // action on timeout; reconcile the actual service rather than replaying.
      execute(manageFile,actions[action],{stdio:['ignore','pipe','pipe'],timeout:150000,maxBuffer:16384,encoding:'utf8'});
      return {submitted:true,action};
    }
  });
}
