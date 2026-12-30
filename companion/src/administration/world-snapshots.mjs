import {constants,openSync,closeSync,lstatSync,fstatSync,realpathSync,readFileSync,writeFileSync,
  fsyncSync,mkdirSync,readdirSync,renameSync,unlinkSync,rmSync} from 'node:fs';
import {join,dirname,isAbsolute} from 'node:path';
import {createHash,randomBytes} from 'node:crypto';

const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const hash=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
const uuid=value=>typeof value==='string'&&/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(value);
const lists=new Set(['whitelist.json','banned-players.json','banned-ips.json','ops.json','usercache.json']);
function directory(path,privateMode=true){
  const stat=lstatSync(path);
  if(!isAbsolute(path)||!stat.isDirectory()||stat.isSymbolicLink()||realpathSync(path)!==path||
      stat.uid!==process.getuid()||privateMode&&(stat.mode&0o077))throw Error('Unsafe snapshot directory');
}
function relative(path){
  if(typeof path!=='string'||path.length>512||path.split('/').length>16||
      !path.split('/').every(part=>/^[A-Za-z0-9_.+-]{1,120}$/.test(part)&&!['.','..'].includes(part))||
      !(path.startsWith('world/')||lists.has(path))||path==='world/session.lock')
    throw Error('Unsupported snapshot path');
  return path;
}
function bytes(path,limit,privateMode){
  const fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try{
    const before=fstatSync(fd);
    if(!before.isFile()||before.uid!==process.getuid()||before.nlink!==1||before.size>limit||
        privateMode&&(before.mode&0o077))throw Error('Unsafe snapshot file');
    const value=readFileSync(fd),after=fstatSync(fd);
    if(value.length!==before.size||after.size!==before.size||after.mtimeMs!==before.mtimeMs||
        after.ctimeMs!==before.ctimeMs||after.nlink!==1)throw Error('Snapshot source changed during read');
    return value;
  }finally{closeSync(fd)}
}
function syncDirectory(path){
  const fd=openSync(path,constants.O_RDONLY);try{fsyncSync(fd)}finally{closeSync(fd)}
}
function createFile(path,value){
  const fd=openSync(path,constants.O_CREAT|constants.O_EXCL|constants.O_WRONLY|constants.O_NOFOLLOW,0o600);
  try{writeFileSync(fd,value);fsyncSync(fd)}finally{closeSync(fd)}
}
function syncTree(path){
  directory(path);
  for(const entry of readdirSync(path)){
    const child=join(path,entry),stat=lstatSync(child);
    if(stat.isDirectory())syncTree(child);
    else if(!stat.isFile()||stat.isSymbolicLink())throw Error('Unsafe staged snapshot');
  }
  syncDirectory(path);
}

/** Offline world/player-list snapshots only; never production in-place restore. */
export class WorldSnapshots{
  #source;#state;#backups;#restores;#target;#runtime;#offline;#locked=false;
  #maxBytes;#maxFiles;#maxFileBytes;
  constructor({sourceDirectory,stateDirectory,target,runtimeIdentity,assertOffline,
    maxBytes=268435456,maxFiles=4096,maxFileBytes=67108864}){
    if(target?.server!=='VoiceSurvival'||!uuid(target.worldId)||!hash(runtimeIdentity)||
        typeof assertOffline!=='function'||![maxBytes,maxFiles,maxFileBytes].every(v=>Number.isSafeInteger(v)&&v>0)||
        maxBytes>1073741824||maxFiles>100000||maxFileBytes>268435456)throw Error('Invalid snapshot binding');
    directory(sourceDirectory);directory(stateDirectory);
    if(sourceDirectory===stateDirectory||sourceDirectory.startsWith(stateDirectory+'/')||
        stateDirectory.startsWith(sourceDirectory+'/'))throw Error('Snapshot storage must be outside source data');
    this.#source=sourceDirectory;this.#state=stateDirectory;
    this.#backups=join(stateDirectory,'backups');this.#restores=join(stateDirectory,'restores');
    for(const path of [this.#backups,this.#restores]){
      try{mkdirSync(path,{mode:0o700})}catch(error){if(error.code!=='EEXIST')throw error}
      directory(path);
    }
    this.#target=Object.freeze({server:target.server,worldId:target.worldId});this.#runtime=runtimeIdentity;
    this.#offline=assertOffline;this.#maxBytes=maxBytes;this.#maxFiles=maxFiles;this.#maxFileBytes=maxFileBytes;
  }
  #tree(root,privateMode){
    directory(root,privateMode);
    if(privateMode&&readdirSync(root).some(name=>name!=='world'&&!lists.has(name)))
      throw Error('Unmanaged backup payload entry');
    const files=[];let total=0,visited=0;
    const add=path=>{
      relative(path);
      const value=bytes(join(root,path),this.#maxFileBytes,privateMode);
      total+=value.length;
      if(files.length>=this.#maxFiles||total>this.#maxBytes)throw Error('Snapshot capacity exceeded');
      files.push({path,size:value.length,sha256:sha(value)});
    };
    const walk=(path,depth)=>{
      if(depth>15||++visited>this.#maxFiles*2)throw Error('Snapshot directory limit');
      directory(join(root,path),privateMode);
      for(const name of readdirSync(join(root,path)).sort()){
        const child=path+'/'+name;
        if(child==='world/session.lock'){
          if(privateMode)throw Error('Runtime lock cannot be restored');
          continue;
        }
        relative(child);
        const stat=lstatSync(join(root,child));
        if(stat.isSymbolicLink())throw Error('Snapshot symlink refused');
        if(stat.isDirectory())walk(child,depth+1);else add(child);
      }
    };
    walk('world',0);
    for(const path of [...lists].sort()){
      try{lstatSync(join(root,path))}catch(error){if(error.code==='ENOENT')continue;throw error}
      add(path);
    }
    if(!files.some(file=>file.path==='world/level.dat'))throw Error('Minecraft level data required');
    files.sort((a,b)=>a.path<b.path?-1:a.path>b.path?1:0);
    return {files,totalBytes:total};
  }
  #manifest(tree){
    return {version:1,target:this.#target,runtimeIdentity:this.#runtime,scope:'offline_world_and_player_lists',...tree};
  }
  source(){
    this.#offline();
    const tree=this.#tree(this.#source,false),manifest=this.#manifest(tree);
    this.#offline();
    return {id:sha(Buffer.from(JSON.stringify(manifest))),files:tree.files.length,totalBytes:tree.totalBytes};
  }
  assertTarget(target){
    if(JSON.stringify(target)!==JSON.stringify(this.#target))throw Error('Snapshot target mismatch');
  }
  withLock(operationId,work){
    if(!hash(operationId)||this.#locked||typeof work!=='function')throw Error('Snapshot writer unavailable');
    directory(this.#state);
    const path=join(this.#state,'maintenance.lock');
    const fd=openSync(path,constants.O_CREAT|constants.O_EXCL|constants.O_WRONLY|constants.O_NOFOLLOW,0o600);
    const inode=fstatSync(fd).ino;
    try{
      writeFileSync(fd,JSON.stringify({operationId,pid:process.pid}));fsyncSync(fd);
      this.#locked=true;const value=work();
      if(value&&typeof value.then==='function'){Promise.resolve(value).catch(()=>{});throw Error('Maintenance lock must not yield')}
      return value;
    }finally{
      this.#locked=false;closeSync(fd);
      if(lstatSync(path).ino!==inode)throw Error('Maintenance lock ownership changed');
      unlinkSync(path);syncDirectory(this.#state);
    }
  }
  #read(id){
    if(!hash(id))throw Error('Invalid backup identity');
    const root=join(this.#backups,id);directory(root);
    const value=bytes(join(root,'manifest.json'),1048576,true),manifest=JSON.parse(value.toString('utf8'));
    if(sha(value)!==id||manifest.version!==1||JSON.stringify(manifest.target)!==JSON.stringify(this.#target)||
        manifest.runtimeIdentity!==this.#runtime||manifest.scope!=='offline_world_and_player_lists'||
        !Array.isArray(manifest.files)||manifest.files.length>this.#maxFiles||
        !Number.isSafeInteger(manifest.totalBytes)||manifest.totalBytes<1||manifest.totalBytes>this.#maxBytes)
      throw Error('Backup identity or compatibility mismatch');
    let total=0;const paths=new Set();
    for(const file of manifest.files){
      relative(file.path);
      if(Object.keys(file).sort().join(',')!=='path,sha256,size'||paths.has(file.path)||!hash(file.sha256)||
          !Number.isSafeInteger(file.size)||file.size<0||file.size>this.#maxFileBytes)throw Error('Invalid backup record');
      paths.add(file.path);total+=file.size;
    }
    if(total!==manifest.totalBytes||!paths.has('world/level.dat'))throw Error('Invalid backup totals');
    return {root,manifest};
  }
  #verified(id){
    const record=this.#read(id),tree=this.#tree(join(record.root,'data'),true);
    if(JSON.stringify(this.#manifest(tree))!==JSON.stringify(record.manifest))throw Error('Backup content verification failed');
    return record;
  }
  verify(id){
    const {manifest}=this.#verified(id);
    return {backup:id,files:manifest.files.length,totalBytes:manifest.totalBytes,scope:manifest.scope};
  }
  #copy(source,destination,manifest,privateMode){
    mkdirSync(destination,{mode:0o700});
    for(const file of manifest.files){
      const value=bytes(join(source,file.path),this.#maxFileBytes,privateMode);
      if(value.length!==file.size||sha(value)!==file.sha256)throw Error('Copy source changed');
      const target=join(destination,file.path);
      mkdirSync(dirname(target),{recursive:true,mode:0o700});directory(dirname(target));
      createFile(target,value);
    }
  }
  create(expected){
    if(!this.#locked||!hash(expected))throw Error('Backup requires its maintenance writer lock');
    this.#offline();
    const manifest=this.#manifest(this.#tree(this.#source,false)),value=Buffer.from(JSON.stringify(manifest)),id=sha(value);
    if(id!==expected)throw Error('Offline source revision changed');
    const final=join(this.#backups,id);
    try{lstatSync(final);return {...this.verify(id),duplicate:true}}
    catch(error){if(error.code!=='ENOENT')throw error}
    const stage=join(this.#backups,'.pending-'+randomBytes(16).toString('hex'));
    mkdirSync(stage,{mode:0o700});
    try{
      this.#copy(this.#source,join(stage,'data'),manifest,false);
      if(this.source().id!==expected)throw Error('Offline source changed while copying');
      createFile(join(stage,'manifest.json'),value);syncTree(stage);
      this.#offline();renameSync(stage,final);syncDirectory(this.#backups);
      return {...this.verify(id),duplicate:false};
    }finally{rmSync(stage,{recursive:true,force:true})}
  }
  restoreIsolated(backup,restoration){
    if(!this.#locked||!hash(restoration))throw Error('Restore requires its maintenance writer lock');
    const {root,manifest}=this.#verified(backup),final=join(this.#restores,restoration);
    try{lstatSync(final);return {...this.verifyRestore(restoration,backup),duplicate:true}}
    catch(error){if(error.code!=='ENOENT')throw error}
    const stage=join(this.#restores,'.pending-'+randomBytes(16).toString('hex'));
    mkdirSync(stage,{mode:0o700});
    try{
      this.#copy(join(root,'data'),join(stage,'data'),manifest,true);
      createFile(join(stage,'restoration.json'),Buffer.from(JSON.stringify({version:1,restoration,backup,
        originTarget:this.#target,executionAuthority:false})));
      syncTree(stage);renameSync(stage,final);syncDirectory(this.#restores);
      return {...this.verifyRestore(restoration,backup),duplicate:false};
    }finally{rmSync(stage,{recursive:true,force:true})}
  }
  verifyRestore(restoration,backup){
    if(!hash(restoration))throw Error('Invalid isolated restoration');
    const {manifest}=this.#verified(backup),root=join(this.#restores,restoration);directory(root);
    const record=JSON.parse(bytes(join(root,'restoration.json'),4096,true).toString('utf8'));
    if(JSON.stringify(record)!==JSON.stringify({version:1,restoration,backup,originTarget:this.#target,executionAuthority:false})||
        JSON.stringify(this.#manifest(this.#tree(join(root,'data'),true)))!==JSON.stringify(manifest))
      throw Error('Isolated restoration verification failed');
    return {restoration,backup,files:manifest.files.length,totalBytes:manifest.totalBytes,
      scope:'isolated_copy_only',executionAuthority:false};
  }
}
