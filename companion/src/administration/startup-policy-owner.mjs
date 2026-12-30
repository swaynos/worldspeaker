import {constants,openSync,closeSync,fstatSync,lstatSync,realpathSync,readFileSync,
  writeFileSync,fsyncSync,mkdirSync,readdirSync,renameSync,unlinkSync} from 'node:fs';
import {dirname,join,resolve} from 'node:path';
import {createHash,randomBytes} from 'node:crypto';
import {validateOperation} from './operation-catalogue.mjs';

export const startupPolicyOperations=Object.freeze([
  'worldspeaker.conversation.set','worldspeaker.access.denial.set','worldspeaker.policy.rollback'
]);
const abilities=['worldspeaker.core.observe_player','worldspeaker.core.strike_lightning'];
const id=ability=>'discord-administration-'+ability.split('.').at(-1);
const canonical=value=>value&&typeof value==='object'?(Array.isArray(value)?
  '['+value.map(canonical).join(',')+']':'{'+Object.keys(value).sort().map(key=>JSON.stringify(key)+':'+canonical(value[key])).join(',')+'}'):JSON.stringify(value);
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const digest=value=>sha(canonical(value));
const hash=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
const copy=value=>JSON.parse(JSON.stringify(value));
function directory(path){
  const stat=lstatSync(path);
  if(path!==resolve(path)||realpathSync(path)!==path||!stat.isDirectory()||stat.isSymbolicLink()||
      stat.uid!==process.getuid()||(stat.mode&0o077))throw Error('Private startup owner directory required');
}
function read(path,max=32768){
  directory(dirname(path));
  const fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try{
    const before=fstatSync(fd,{bigint:true});
    if(!before.isFile()||before.uid!==BigInt(process.getuid())||(before.mode&0o077n)||before.nlink!==1n||
        before.size>BigInt(max))throw Error('Unsafe startup owner file');
    const bytes=readFileSync(fd),after=fstatSync(fd,{bigint:true}),named=lstatSync(path,{bigint:true});
    if(before.dev!==named.dev||before.ino!==named.ino||named.isSymbolicLink()||before.size!==BigInt(bytes.length)||
        before.size!==after.size||before.ctimeNs!==after.ctimeNs||before.mtimeNs!==after.mtimeNs)
      throw Error('Startup owner input changed');
    return {bytes,token:{sha256:sha(bytes),dev:String(before.dev),ino:String(before.ino),
      ctime:String(before.ctimeNs),mtime:String(before.mtimeNs)}};
  }finally{closeSync(fd)}
}
function sync(path){const fd=openSync(path,constants.O_RDONLY);try{fsyncSync(fd)}finally{closeSync(fd)}}
function create(path,bytes){
  const fd=openSync(path,constants.O_CREAT|constants.O_EXCL|constants.O_WRONLY|constants.O_NOFOLLOW,0o600);
  try{writeFileSync(fd,bytes);fsyncSync(fd)}finally{closeSync(fd)}
}
function owned(row){return abilities.some(ability=>row.id===id(ability))}
function projection(bundle){
  return {conversation:{mode:bundle.server.allAuthenticatedPlayers===true?'all_authenticated':'listed',
    playersDigest:digest([...bundle.server.conversationAllowedPlayers].sort()),count:bundle.server.conversationAllowedPlayers.length},
    deniedAbilities:bundle.abilityPolicy.denials.filter(owned).map(row=>row.abilityId).sort(),abilityRevision:bundle.abilityPolicy.revision};
}
function protectedPart(bundle){
  const result=copy(bundle);
  delete result.server.conversationAllowedPlayers;delete result.server.allAuthenticatedPlayers;
  delete result.abilityPolicy.revision;
  result.abilityPolicy.denials=result.abilityPolicy.denials.filter(row=>!owned(row));
  return digest(result);
}

/** File publication only; uses the existing startup loader, never hot-patches live policy. */
export async function createStartupPolicyOwner({target,binding,bootstrapFile,bundleFile,credentialFile,stateDirectory,
  sentinels=[],loadStartupConfig,enabled=false,journalState,assertSourceQuiescent,
  now=Date.now,monotonicNow=()=>performance.now()}){
  if(target?.server!=='VoiceSurvival'||binding?.worldId!==target.worldId||binding?.agentId!=='zeus'||
      typeof loadStartupConfig!=='function'||sentinels.length>8||
      ![bootstrapFile,bundleFile,credentialFile,stateDirectory,...sentinels].every(path=>typeof path==='string'&&path===resolve(path)))
    throw Error('Invalid fixed startup policy binding');
  if(enabled===true&&(typeof journalState!=='function'||typeof assertSourceQuiescent!=='function'))
    throw Error('Durable source journal binding required');
  directory(stateDirectory);directory(dirname(bundleFile));
  if(new Set([bootstrapFile,bundleFile,credentialFile,...sentinels]).size!==3+sentinels.length)
    throw Error('Startup inputs must be distinct');
  const bound=copy(target),expectedBinding=copy(binding),lockPath=join(stateDirectory,'writer.lock');
  function lock(){
    const fd=openSync(lockPath,constants.O_CREAT|constants.O_EXCL|constants.O_WRONLY|constants.O_NOFOLLOW,0o600);
    const inode=fstatSync(fd).ino;let active=true;
    const check=()=>{if(!active||lstatSync(lockPath).ino!==inode)throw Error('Startup writer ownership changed')};
    const close=()=>{if(!active)return;try{check();unlinkSync(lockPath);sync(stateDirectory)}finally{active=false;closeSync(fd)}};
    try{writeFileSync(fd,JSON.stringify({pid:process.pid,nonce:randomBytes(16).toString('hex')}));fsyncSync(fd);sync(stateDirectory)}
    catch(error){close();throw error}
    return {check,close};
  }
  for(const name of ['records','backups']){
    try{mkdirSync(join(stateDirectory,name),{mode:0o700})}catch(error){if(error.code!=='EEXIST')throw error}
    directory(join(stateDirectory,name));
  }
  function records(){
    const directory=join(stateDirectory,'records'),names=readdirSync(directory);
    if(names.length>2048)throw Error('Startup policy receipt capacity');
    return names.map(name=>{
      if(!/^[a-f0-9]{64}\.json$/.test(name))throw Error('Unreconciled startup policy record');
      const row=JSON.parse(read(join(directory,name),8192).bytes);
      if(row.operationId!==name.slice(0,-5)||canonical(row.target)!==canonical(bound)||
          !['executing','verified'].includes(row.state)||!startupPolicyOperations.includes(row.operation))
        throw Error('Invalid startup policy receipt');
      return row;
    });
  }
  function backupRecord(bundle){
    return {version:1,target:bound,binding:expectedBinding,bundle,protectedDigest:protectedPart(bundle),
      credentialDigest:read(credentialFile,86).token.sha256};
  }
  function backup(backupId){
    if(!hash(backupId))throw Error('Invalid policy backup identity');
    const bytes=read(join(stateDirectory,'backups',backupId+'.json'),65536).bytes;
    const record=JSON.parse(bytes);
    if(sha(bytes)!==backupId||record.version!==1||canonical(record.target)!==canonical(bound)||
        canonical(record.binding)!==canonical(expectedBinding)||record.protectedDigest!==protectedPart(record.bundle))
      throw Error('Policy backup binding mismatch');
    return record;
  }
  function tokens(){
    return [read(bootstrapFile,4096).token,read(bundleFile).token,read(credentialFile,86).token,
      ...sentinels.map(file=>read(file,1048576).token)];
  }
  async function view(operation,parameters){
    if(!startupPolicyOperations.includes(operation))throw Error('Unsupported startup policy operation');
    const {parameters:args}=validateOperation(operation,parameters),before=tokens();
    if(operation==='worldspeaker.conversation.set'&&args.mode==='all_authenticated'&&args.players.length)
      throw Error('Universal conversation mode requires empty list');
    const bootstrap=read(bootstrapFile,4096).bytes.toString('utf8');
    if(bootstrap!==`schemaVersion=1\nconfigFile=${bundleFile}\n`)throw Error('Unsupported native bootstrap ownership');
    const loaded=await loadStartupConfig(bundleFile),raw=read(bundleFile).bytes,bundle=JSON.parse(raw);
    if(loaded.configSetSha256!==sha(raw)||loaded.credentialFile!==credentialFile||
        canonical(loaded.binding)!==canonical(expectedBinding)||digest(before)!==digest(tokens()))
      throw Error('Native startup snapshot changed or target mismatched');
    for(const row of bundle.abilityPolicy.denials.filter(owned))
      if(!abilities.some(ability=>row.id===id(ability)&&row.abilityId===ability&&row.contractVersion===1))
        throw Error('Foreign denial in startup administrator namespace');
    const previous=backupRecord(bundle),backupId=sha(Buffer.from(canonical(previous)));
    const restored=operation==='worldspeaker.policy.rollback'?backup(args.backup):undefined;
    if(restored&&(restored.protectedDigest!==protectedPart(bundle)||
        restored.credentialDigest!==read(credentialFile,86).token.sha256))
      throw Error('Unmanaged configuration changed; policy rollback refused');
    return {bundle,previous,restored,snapshot:{target:bound,state:{scope:'native_startup_policy_file',
      inputsDigest:digest(before),bundleDigest:sha(raw),protectedDigest:protectedPart(bundle),
      protectedFilesDigest:digest([before[0],...before.slice(2)]),
      policy:projection(bundle),backupForCurrent:backupId,
      ...(restored?{rollbackBackup:args.backup}:{}),minecraftAdoption:'restart_required'}}};
  }
  async function inspect(operation,args){
    const writer=lock();try{return (await view(operation,args)).snapshot}finally{writer.close()}
  }
  async function prepare(operation,parameters){
    if(enabled!==true)throw Error('Native startup policy mutations disabled');
    const args=validateOperation(operation,parameters).parameters,writer=lock();let stage;
    try{
      assertSourceQuiescent();
      if(records().some(row=>row.state==='executing'||journalState(row.operationId)!=='verified'))
        throw Error('Unsettled startup policy outcome blocks owner lane');
      const current=await view(operation,args),next=copy(current.bundle);
      if(operation==='worldspeaker.conversation.set'){
        if(args.mode==='all_authenticated'&&args.players.length)throw Error('Universal conversation mode requires empty list');
        next.server.conversationAllowedPlayers=[...args.players].sort();
        if(args.mode==='all_authenticated')next.server.allAuthenticatedPlayers=true;
        else delete next.server.allAuthenticatedPlayers;
      }else if(operation==='worldspeaker.access.denial.set'){
        next.abilityPolicy.denials=next.abilityPolicy.denials.filter(row=>row.id!==id(args.ability));
        if(args.denied)next.abilityPolicy.denials.push({id:id(args.ability),abilityId:args.ability,contractVersion:1});
      }else{
        next.server.conversationAllowedPlayers=copy(current.restored.bundle.server.conversationAllowedPlayers);
        if(current.restored.bundle.server.allAuthenticatedPlayers===true)next.server.allAuthenticatedPlayers=true;
        else delete next.server.allAuthenticatedPlayers;
        next.abilityPolicy.denials=[...next.abilityPolicy.denials.filter(row=>!owned(row)),
          ...current.restored.bundle.abilityPolicy.denials.filter(owned).map(copy)];
      }
      if(canonical(next.abilityPolicy.denials)!==canonical(current.bundle.abilityPolicy.denials)){
        if(!Number.isSafeInteger(next.abilityPolicy.revision)||next.abilityPolicy.revision===Number.MAX_SAFE_INTEGER)
          throw Error('Ability policy revision exhausted');
        next.abilityPolicy.revision++;
      }
      if(protectedPart(next)!==current.snapshot.state.protectedDigest)throw Error('Unmanaged startup settings changed');
      const unchanged=canonical(next)===canonical(current.bundle);
      const bytes=Buffer.from(JSON.stringify(next,null,2)+'\n');
      if(bytes.length>32768)throw Error('Startup policy bundle capacity');
      stage=join(dirname(bundleFile),'.policy-stage-'+randomBytes(16).toString('hex')+'.json');
      create(stage,bytes);sync(dirname(stage));
      // The actual shared startup parser validates the candidate, including credentials.
      const validated=await loadStartupConfig(stage);
      if(validated.configSetSha256!==sha(bytes)||canonical(validated.binding)!==canonical(expectedBinding)||
          validated.credentialFile!==credentialFile)throw Error('Invalid native startup candidate');
      const backupBytes=Buffer.from(canonical(current.previous)),backupId=sha(backupBytes);
      const backupFile=join(stateDirectory,'backups',backupId+'.json');
      try{create(backupFile,backupBytes);sync(dirname(backupFile))}
      catch(error){if(error.code!=='EEXIST')throw error;if(!read(backupFile,65536).bytes.equals(backupBytes))throw Error('Policy backup mismatch')}
      let used=false;
      return {snapshot:current.snapshot,commit(operationId,deadline){
        writer.check();
        const remaining=deadline-now();
        if(used||!hash(operationId)||!Number.isSafeInteger(deadline)||remaining<=0||remaining>1000||
            journalState(operationId)!=='executing')throw Error('Native policy final admission unavailable');
        used=true;const expires=monotonicNow()+remaining;
        const expired=()=>now()>=deadline||monotonicNow()>=expires;
        if(records().some(row=>row.operationId===operationId))throw Error('Startup policy identity already used; never replay');
        if(digest(tokens())!==current.snapshot.state.inputsDigest||expired())throw Error('Native policy baseline changed or expired');
        const record={operationId,operation,target:bound,argumentsDigest:digest(args),state:'executing',
          backup:backupId,protectedDigest:current.snapshot.state.protectedDigest,
          protectedFilesDigest:current.snapshot.state.protectedFilesDigest,
          nextBundleDigest:unchanged?current.snapshot.state.bundleDigest:sha(bytes)};
        const path=join(stateDirectory,'records',operationId+'.json');
        create(path,Buffer.from(canonical(record)));sync(dirname(path));writer.check();
        if(digest(tokens())!==current.snapshot.state.inputsDigest||expired())throw Error('Admitted startup policy uncertain; do not replay');
        if(!unchanged){renameSync(stage,bundleFile);stage=undefined;sync(dirname(bundleFile))}
        if(read(bundleFile).token.sha256!==record.nextBundleDigest)throw Error('Saved startup bundle mismatch');
        const finished={...record,state:'verified',unchanged},temporary=path+'.pending';
        create(temporary,Buffer.from(canonical(finished)));renameSync(temporary,path);sync(dirname(path));
        return {operationId,status:'verified',backup:backupId,bundleDigest:record.nextBundleDigest,unchanged};
      },close(){
        try{if(stage){unlinkSync(stage);stage=undefined}}finally{writer.close()}
      }};
    }catch(error){try{if(stage)unlinkSync(stage)}finally{writer.close()}throw error}
  }
  function lookup(operationId){if(!hash(operationId))throw Error('Invalid native policy identity');return records().find(row=>row.operationId===operationId)??null}
  return Object.freeze({inspect,prepare,lookup});
}
