import {constants,openSync,closeSync,fstatSync,readFileSync,writeFileSync,fsyncSync,
  lstatSync,realpathSync,renameSync,unlinkSync} from 'node:fs';
import {dirname,join,isAbsolute} from 'node:path';
import {createHash,randomBytes} from 'node:crypto';
import {validateOperation} from './operation-catalogue.mjs';

const settings=Object.freeze({
  maxPlayers:{env:'MAX_PLAYERS',minimum:1,maximum:1000},
  motd:{env:'MOTD'},
  viewDistance:{env:'VIEW_DISTANCE',minimum:2,maximum:32},
  simulationDistance:{env:'SIMULATION_DISTANCE',minimum:2,maximum:32}
});
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const hash=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
const uuid=value=>typeof value==='string'&&/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(value);
function value(setting,input){
  const definition=settings[setting];
  if(!definition)throw Error('Unsupported configuration setting');
  if(setting==='motd'){
    if(typeof input!=='string'||input.length<1||input.length>160||/[\u0000-\u001f\u007f\u2028\u2029]/.test(input))
      throw Error('Invalid MOTD');
  }else if(!Number.isSafeInteger(input)||input<definition.minimum||input>definition.maximum)
    throw Error('Invalid configuration value');
  return input;
}
export function configurationValues(environment){
  return Object.fromEntries(Object.entries(settings).map(([name,{env}])=>{
    const raw=environment?.[env];
    if(typeof raw!=='string'&&typeof raw!=='number')throw Error('Effective configuration unavailable');
    const parsed=name==='motd'?raw:typeof raw==='number'?raw:/^\d+$/.test(raw)?Number(raw):NaN;
    return [name,value(name,parsed)];
  }));
}
function privateDirectory(path){
  const stat=lstatSync(path);
  if(!isAbsolute(path)||!stat.isDirectory()||stat.isSymbolicLink()||realpathSync(path)!==path||
      stat.uid!==process.getuid()||(stat.mode&0o077))throw Error('Unsafe configuration directory');
}
function privateFile(path,limit=1024*1024){
  const fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try{
    const stat=fstatSync(fd);
    if(!stat.isFile()||stat.uid!==process.getuid()||stat.nlink!==1||(stat.mode&0o077)||stat.size>limit)
      throw Error('Unsafe configuration file');
    return readFileSync(fd);
  }finally{closeSync(fd)}
}
function syncDirectory(path){const fd=openSync(path,constants.O_RDONLY);try{fsyncSync(fd)}finally{closeSync(fd)}}
function createPrivate(path,bytes){
  const fd=openSync(path,constants.O_CREAT|constants.O_EXCL|constants.O_WRONLY,0o600);
  try{writeFileSync(fd,bytes);fsyncSync(fd)}finally{closeSync(fd)}
}
function managed(document,{backup=false}={}){
  const env=document?.services?.minecraft?.environment;
  if(!env||typeof env!=='object'||Array.isArray(env))throw Error('Expected mapped Minecraft environment');
  return Object.fromEntries(Object.values(settings).map(({env:key})=>{
    if(!backup&&Object.hasOwn(env,key)&&env[key]===null)throw Error('Inherited null configuration source unsupported');
    const v=env[key]??null;
    if(v!==null&&!(typeof v==='string'&&v.length<=1024)&&!Number.isSafeInteger(v))
      throw Error('Invalid managed environment source');
    return [key,v];
  }));
}

/**
 * Edits ONLY four gameplay environment keys in an owner-supplied Compose
 * overlay. Rendering and live reads are fixed trusted adapters, not model APIs.
 * No restart, shell, Docker or arbitrary property authority is exposed.
 */
export function createConfigurationHandlers({target,overlayFile,stateDirectory,render,readRuntime}){
  if(target?.server!=='VoiceSurvival'||!uuid(target.worldId)||!isAbsolute(overlayFile)||
      typeof render!=='function'||typeof readRuntime!=='function')throw Error('Invalid configuration binding');
  privateDirectory(dirname(overlayFile));privateDirectory(stateDirectory);
  const bound=Object.freeze({server:target.server,worldId:target.worldId});
  function source(){
    const bytes=privateFile(overlayFile),document=JSON.parse(bytes.toString('utf8'));
    managed(document);
    return {bytes,document,revision:sha(bytes)};
  }
  function effective(document){
    const observed=render(document);
    if(!hash(observed?.fingerprint))throw Error('Effective source revision unavailable');
    const values=Object.fromEntries(Object.keys(settings).map(key=>[key,value(key,observed.values?.[key])]));
    return {fingerprint:observed.fingerprint,values};
  }
  function backupOf(current){
    const bytes=Buffer.from(JSON.stringify({version:1,target:bound,sourceRevision:current.revision,
      managed:managed(current.document)}));
    return {id:sha(bytes),bytes};
  }
  function readBackup(id){
    if(!hash(id))throw Error('Invalid configuration rollback identity');
    const bytes=privateFile(join(stateDirectory,id+'.json'),4096),record=JSON.parse(bytes.toString('utf8'));
    if(sha(bytes)!==id||record.version!==1||JSON.stringify(record.target)!==JSON.stringify(bound)||
        !hash(record.sourceRevision)||Object.keys(record.managed??{}).sort().join(',')!==
          Object.values(settings).map(s=>s.env).sort().join(','))throw Error('Invalid configuration backup');
    // Validate using the same restricted source shape; no unmanaged data exists.
    managed({services:{minecraft:{environment:record.managed}}},{backup:true});
    return record;
  }
  function build(operation,parameters){
    validateOperation(operation,parameters);
    const current=source(),before=effective(current.document),candidate=structuredClone(current.document);
    let requested;
    if(operation==='configuration.set'){
      const normalized=value(parameters.setting,parameters.value);requested=normalized;
      // Compose interpolates environment strings. "$$" preserves literal user
      // text instead of reading host environment variables or secrets.
      candidate.services.minecraft.environment[settings[parameters.setting].env]=String(normalized).replaceAll('$',()=> '$$');
    }else{
      const backup=readBackup(parameters.backup);
      for(const [key,raw] of Object.entries(backup.managed)){
        if(raw===null)delete candidate.services.minecraft.environment[key];
        else candidate.services.minecraft.environment[key]=raw;
      }
    }
    const after=effective(candidate),bytes=Buffer.from(JSON.stringify(candidate,null,2)+'\n'),backup=backupOf(current);
    if(operation==='configuration.set'&&after.values[parameters.setting]!==requested)
      throw Error('Compose did not preserve the requested configuration value');
    return {current,candidate,bytes,backup,snapshot:{target:bound,state:{
      sourceRevision:current.revision,effectiveRevision:before.fingerprint,
      candidateRevision:sha(bytes),desired:after.values,rollbackId:backup.id,restartRequired:true
    }}};
  }
  function observe(){
    const current=source(),desired=effective(current.document).values;
    try{
      const runtime=readRuntime();
      if(typeof runtime?.epoch!=='string'||!runtime.epoch)throw Error('Runtime epoch unavailable');
      const running=Object.fromEntries(Object.keys(settings).map(key=>[key,value(key,runtime.values?.[key])]));
      return {sourceRevision:current.revision,desired,running,epoch:runtime.epoch,
        activation:Object.keys(settings).every(k=>desired[k]===running[k])?'active':'pending_restart'};
    }catch{return {sourceRevision:current.revision,desired,activation:'unobserved'}}
  }
  const handlers=Object.fromEntries(['configuration.set','configuration.rollback'].map(operation=>[operation,{
    capture(parameters,{assertCurrent}){assertCurrent();return build(operation,parameters).snapshot},
    async apply(parameters,{expected,commit,operationId}){
      if(!hash(operationId))throw Error('Invalid configuration operation identity');
      return commit(admit=>{
        // Cooperating writers must hold this same lock. Never steal a stale
        // lock automatically: an interrupted writer requires reconciliation.
        const lock=overlayFile+'.worldspeaker.lock';
        const fd=openSync(lock,constants.O_CREAT|constants.O_EXCL|constants.O_WRONLY,0o600);
        const inode=fstatSync(fd).ino;
        try{
          writeFileSync(fd,JSON.stringify({operationId,pid:process.pid,createdAt:Date.now()}));fsyncSync(fd);
          const plan=build(operation,parameters);
          return admit(plan.snapshot,()=>{
            const backupPath=join(stateDirectory,plan.backup.id+'.json');
            try{createPrivate(backupPath,plan.backup.bytes);syncDirectory(stateDirectory)}
            catch(error){
              if(error.code!=='EEXIST'||!privateFile(backupPath,4096).equals(plan.backup.bytes))throw error;
            }
            if(source().revision!==expected.state.sourceRevision)throw Error('Configuration source changed');
            const temporary=overlayFile+'.'+randomBytes(16).toString('hex')+'.tmp';
            try{
              createPrivate(temporary,plan.bytes);
              if(source().revision!==expected.state.sourceRevision)throw Error('Configuration source changed');
              renameSync(temporary,overlayFile);syncDirectory(dirname(overlayFile));
            }finally{try{unlinkSync(temporary)}catch(error){if(error.code!=='ENOENT')throw error}}
            return {savedRevision:sha(plan.bytes),rollbackId:plan.backup.id,restartRequired:true};
          });
        }finally{
          closeSync(fd);
          if(lstatSync(lock).ino===inode)unlinkSync(lock);
        }
      });
    },
    verify(parameters,{expected,receipt,assertCurrent}){
      validateOperation(operation,parameters);assertCurrent();
      const current=source(),observed=observe();
      return {verified:receipt?.savedRevision===expected.state.candidateRevision&&
        current.revision===receipt.savedRevision&&receipt.rollbackId===expected.state.rollbackId&&
        Object.keys(settings).every(k=>observed.desired[k]===expected.state.desired[k])&&
        readBackup(receipt.rollbackId).sourceRevision===expected.state.sourceRevision,
        target:bound,observation:{...observed,scope:'saved_configuration',restartRequired:true,
          rollbackId:receipt.rollbackId}};
    }
  }]));
  return {handlers,observe};
}
