import {fileURLToPath} from 'node:url';
import {performance} from 'node:perf_hooks';
import {randomBytes} from 'node:crypto';
import {AdministrativeJournal} from './journal.mjs';
import {ConversationReceipts} from './conversation-receipts.mjs';
import {MaintenanceJobs} from './maintenance-jobs.mjs';
import {maintenanceWorkerIdentity,privateMaintenanceFile} from './maintenance-service.mjs';
import {AdministrativeExecutor} from './execution.mjs';

/** Entry helper for an owner-qualified, fixed handler adapter. No model code loading. */
export async function runMaintenanceWorker(scriptURL,createHandlers){
  if(!process.send||typeof createHandlers!=='function')throw Error('Maintenance IPC required');
  const configPath=process.argv[2],identity=process.argv[3],script=fileURLToPath(scriptURL);
  const config=JSON.parse(privateMaintenanceFile(configPath,16384).toString('utf8'));
  const revision=maintenanceWorkerIdentity(script,configPath);
  const initialized=new Promise(resolve=>process.once('message',resolve));
  process.send({type:'maintenance_ready'});
  const init=await initialized;
  if(init?.type!=='maintenance_init'||init.id!==identity||init.capabilityRevision!==revision)
    throw Error('Maintenance worker binding unavailable');
  const journal=new AdministrativeJournal(config.journalPath);
  const receipts=new ConversationReceipts({path:config.receiptsPath,binding:config.binding});
  const jobs=new MaintenanceJobs({path:config.jobsPath,binding:config.binding,target:config.target,
    capabilityRevision:revision,journal,receipts,enabled:true});
  const job=jobs.workerView(identity,init.owner),controller=new AbortController(),pending=new Map();
  const signal=controller.signal;
  const listener=message=>{
    if(message?.type==='maintenance_cancel')controller.abort();
    const response=pending.get(message?.challengeId);
    if(response)response(message);
  };
  process.on('message',listener);process.on('disconnect',()=>controller.abort());
  let grant,issuedAt,issuedMono;
  const guard=()=>{if(signal.aborted||!process.connected)throw Error('Maintenance owner disconnected');jobs.assertCurrent(identity,init.owner)};
  const authority={origin:job.delegation.origin,assertCurrent:guard,async authorize(){
    guard();grant=undefined;
    const challengeId=randomBytes(32).toString('hex'),began=Date.now(),mono=performance.now();
    const abort=AbortSignal.any([signal,AbortSignal.timeout(1000)]);
    try{
      const response=await new Promise((resolve,reject)=>{
        const stop=()=>reject(Error('Maintenance authorization expired'));
        pending.set(challengeId,message=>{abort.removeEventListener('abort',stop);resolve(message)});
        abort.addEventListener('abort',stop,{once:true});
        process.send({type:'maintenance_authorize',id:identity,digest:job.digest,challengeId,budgetMillis:1000});
      });
      guard();
      if(response.type!=='maintenance_grant'||response.id!==identity||response.digest!==job.digest||
          response.challengeId!==challengeId||response.validForMillis!==1000||Date.now()<began||
          Date.now()>=began+1000||performance.now()-mono>=1000)throw Error('Maintenance grant unavailable');
      grant=response;issuedAt=began;issuedMono=mono;
    }finally{pending.delete(challengeId)}
  },assertEffectCurrent(){
    guard();
    if(!grant||Date.now()<issuedAt||Date.now()>=issuedAt+1000||performance.now()-issuedMono>=1000)
      throw Error('Maintenance final admission expired');
  },getEffectDeadline(){this.assertEffectCurrent();return issuedAt+1000}};
  const begin=journal.begin.bind(journal);
  journal.begin=(id,...rest)=>{
    if(id!==identity)throw Error('Worker operation mismatch');
    jobs.admit(identity,init.owner);
    return begin(id,...rest);
  };
  let result;
  try{
    guard();
    const handlers=await createHandlers(config);
    const executor=new AdministrativeExecutor({journal,target:config.target,handlers,mutationsEnabled:true,timeoutMillis:180000});
    result=await executor.execute(identity,authority,signal);
  }catch{
    const record=journal.get(identity);
    if(record.state==='executing')result=journal.finish(identity,'unknown',{reason:'Maintenance worker interrupted; no replay'});
    else if(['requested','confirmed'].includes(record.state))result=journal.failBeforeExecution(identity,{reason:'Maintenance refused before effect'});
    else result=record;
  }finally{
    process.off('message',listener);jobs.close();receipts.close();journal.close();
  }
  if(process.connected){
    process.send({type:'maintenance_result',id:identity,record:result},()=>process.disconnect());
  }
}
