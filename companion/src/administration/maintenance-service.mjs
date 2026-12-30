import {constants,openSync,closeSync,fstatSync,readFileSync,lstatSync,realpathSync} from 'node:fs';
import {dirname,isAbsolute} from 'node:path';
import {spawn} from 'node:child_process';
import {performance} from 'node:perf_hooks';
import {maintenanceDigest} from './maintenance-jobs.mjs';

export function privateMaintenanceFile(path,limit){
  const parent=dirname(path),directory=lstatSync(parent);
  if(!isAbsolute(path)||!directory.isDirectory()||directory.isSymbolicLink()||realpathSync(parent)!==parent||
      directory.uid!==process.getuid()||(directory.mode&0o077))throw Error('Unsafe worker directory');
  const fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try{
    const file=fstatSync(fd);
    if(!file.isFile()||file.uid!==process.getuid()||(file.mode&0o077)||file.nlink!==1||file.size>limit)
      throw Error('Unsafe worker file');
    return readFileSync(fd);
  }finally{closeSync(fd)}
}
export function maintenanceWorkerIdentity(script,config){
  return maintenanceDigest({script:maintenanceDigest(privateMaintenanceFile(script,1048576).toString('base64')),
    config:maintenanceDigest(privateMaintenanceFile(config,16384).toString('base64'))});
}
function bounded(work,signal){
  if(signal.aborted)return Promise.reject(Error('Maintenance authorization ended'));
  return new Promise((resolve,reject)=>{
    const abort=()=>reject(Error('Maintenance authorization ended'));
    signal.addEventListener('abort',abort,{once:true});
    Promise.resolve().then(()=>{if(signal.aborted)throw Error('Authorization ended');return work()})
      .then(resolve,reject).finally(()=>signal.removeEventListener('abort',abort));
  });
}

/** Service owner keeps status responsive while one pinned child does blocking I/O. */
export class MaintenanceService{
  #jobs;#script;#config;#revision;#authorize;#limit;#event;#active=new Map();
  constructor({jobs,workerScript,workerConfig,capabilityRevision,authorizeRequester,maxWorkerMillis=180000,onEvent=()=>{}}){
    if(!jobs||typeof authorizeRequester!=='function'||typeof onEvent!=='function'||
        !Number.isSafeInteger(maxWorkerMillis)||maxWorkerMillis<1||maxWorkerMillis>360000||
        maintenanceWorkerIdentity(workerScript,workerConfig)!==capabilityRevision)throw Error('Unqualified maintenance worker');
    this.#jobs=jobs;this.#script=workerScript;this.#config=workerConfig;this.#revision=capabilityRevision;
    this.#authorize=authorizeRequester;this.#limit=maxWorkerMillis;this.#event=onEvent;
  }
  submit(authority){return this.#jobs.submit(authority)}
  status(identity,authority){return this.#jobs.status(identity,authority)}
  pendingRecords(origin){return this.#jobs.pendingRecords(origin)}
  operationIds(){return this.#jobs.operationIds()}
  assertConversationScope(journal,target,binding){this.#jobs.assertConversationScope(journal,target,binding)}
  async cancel(identity,authority){
    const result=await this.#jobs.cancel(identity,authority),child=this.#active.get(identity);
    if(child?.connected)child.send({type:'maintenance_cancel'},()=>{});
    return result;
  }
  async runNext(){
    if(maintenanceWorkerIdentity(this.#script,this.#config)!==this.#revision)throw Error('Worker artifact changed');
    const job=this.#jobs.claim();
    if(!job)return undefined;
    if(job.delegation.capabilityRevision!==this.#revision)return this.#jobs.finish(job.id,job.owner);
    return new Promise((resolve,reject)=>{
      let result,finished=false,initialized=false;
      const seen=new Set();
      const child=spawn(process.execPath,[this.#script,this.#config,job.id],
        {stdio:['ignore','ignore','pipe','ipc'],
          env:Object.fromEntries(['PATH','HOME','TMPDIR','LANG','LC_ALL'].filter(key=>process.env[key]!==undefined)
            .map(key=>[key,process.env[key]]))});
      this.#active.set(job.id,child);
      child.stderr.on('data',()=>{}); // Do not expose arbitrary subprocess diagnostics.
      const timer=setTimeout(()=>{child.kill('SIGKILL')},this.#limit);
      const finish=()=>{
        if(finished)return;finished=true;clearTimeout(timer);this.#active.delete(job.id);
        try{resolve(this.#jobs.finish(job.id,job.owner,result))}
        catch{reject(Error('Maintenance outcome unavailable; reconcile without replay'))}
      };
      child.on('error',finish);child.on('exit',finish);
      child.on('message',async message=>{
        if(finished||!message||typeof message!=='object')return;
        if(message.type==='maintenance_ready'&&!initialized){
          initialized=true;
          if(child.connected)child.send({type:'maintenance_init',id:job.id,owner:job.owner,capabilityRevision:this.#revision},()=>{});
        }else if(message.type==='maintenance_authorize'){
          const began=performance.now(),signal=AbortSignal.timeout(1000);
          try{
            if(!initialized||message.id!==job.id||message.digest!==job.digest||
                !/^[a-f0-9]{64}$/.test(message.challengeId)||seen.has(message.challengeId)||seen.size>=16||
                message.budgetMillis!==1000)throw Error('Invalid worker challenge');
            seen.add(message.challengeId);this.#jobs.assertCurrent(job.id,job.owner);
            const grant=await bounded(()=>this.#authorize({delegation:structuredClone(job.delegation),
              digest:job.digest,nonce:message.challengeId,signal}),signal);
            this.#jobs.assertCurrent(job.id,job.owner);
            if(grant?.allowed!==true||grant.digest!==job.digest||grant.nonce!==message.challengeId||
                signal.aborted||performance.now()-began>=1000)throw Error('Maintenance requester denied');
            if(child.connected)child.send({type:'maintenance_grant',id:job.id,digest:job.digest,
              challengeId:message.challengeId,validForMillis:1000},()=>{});
          }catch{if(child.connected)child.send({type:'maintenance_denied',challengeId:message.challengeId},()=>{})}
        }else if(message.type==='maintenance_result'&&message.id===job.id){
          result=message.record;
        }else if(message.type==='maintenance_event'&&/^[a-z_]{1,64}$/.test(message.stage)){
          this.#event({id:job.id,stage:message.stage,pid:child.pid});
        }
      });
    });
  }
  get activeCount(){return this.#active.size}
}
