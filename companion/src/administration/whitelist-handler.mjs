import {execFileSync} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {deflateRawSync} from 'node:zlib';
import {constants,openSync,closeSync,fstatSync,readFileSync} from 'node:fs';
import {join,isAbsolute} from 'node:path';
import {validateOperation} from './operation-catalogue.mjs';
import {effectDeadline} from './effect-deadline.mjs';

const uuid=value=>typeof value==='string'&&/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(value);
function jsonFile(path){
  const fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try{
    const stat=fstatSync(fd);
    if(!stat.isFile()||stat.size>1024*1024)throw Error('Whitelist observation unavailable');
    const value=JSON.parse(readFileSync(fd,'utf8'));
    if(!Array.isArray(value)||value.length>4096)throw Error('Whitelist observation unavailable');
    return value;
  }finally{closeSync(fd)}
}
export function cachedProfile(directory,player){
  const entries=jsonFile(join(directory,'usercache.json')).filter(entry=>
    uuid(player)?entry.uuid===player:typeof entry.name==='string'&&entry.name.toLowerCase()===player.toLowerCase());
  if(entries.length!==1||!uuid(entries[0].uuid)||!/^[A-Za-z0-9_]{1,16}$/.test(entries[0].name)||
      !(Date.parse(entries[0].expiresOn)>Date.now()))throw Error('Current cached player identity unavailable');
  return {id:entries[0].uuid,name:entries[0].name};
}

/** A trusted host adapter, not a console tool. The model cannot choose commands or containers. */
export function dockerWhitelistTransport(container,execute=execFileSync){
  return bridgeTransport(container,'wswhitelist',execute);
}
export function dockerPlayerMutationTransport(container,execute=execFileSync){
  return bridgeTransport(container,'wsplayer',execute);
}
export function dockerWorldMutationTransport(container,execute=execFileSync){
  return bridgeTransport(container,'wsworld',execute);
}
export function dockerModerationTransport(container,execute=execFileSync){
  return bridgeTransport(container,'wsmoderation',execute);
}
function bridgeTransport(container,capability,execute){
  if(typeof container!=='string'||!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,95}$/.test(container))
    throw Error('Invalid configured Minecraft container');
  return (action,request)=>{
    if(!['inspect','apply'].includes(action))throw Error('Unsupported whitelist transport action');
    const body=JSON.stringify(request);
    if(Buffer.byteLength(body)>4096)throw Error('Whitelist request size limit');
    let token=Buffer.from(body).toString('base64url');
    if(token.length>900)token='z_'+deflateRawSync(Buffer.from(body)).toString('base64url');
    if(Buffer.byteLength(`${capability} ${action} ${token}`)>1000)throw Error('Whitelist transport packet limit');
    const output=execute('docker',['exec',container,'rcon-cli',`${capability} ${action} ${token}`],
      {encoding:'utf8',timeout:5000,maxBuffer:16384,stdio:['ignore','pipe','pipe']}).trim();
    const match=/^WSADMIN1:([A-Za-z0-9_-]+)$/.exec(output);
    if(!match)throw Error('Whitelist bridge response unavailable');
    const result=JSON.parse(Buffer.from(match[1],'base64url').toString('utf8'));
    if(result.version!==1||result.nonce!==request.nonce||
        !['observed','verified','recorded','submitted','unknown','rejected'].includes(result.status))
      throw Error('Whitelist bridge response unavailable');
    return result;
  };
}

/**
 * Real whitelist handler for the default-off server-thread compare-and-apply
 * bridge. No standalone RCON whitelist command or direct whitelist-file write.
 * The supplied transport and data directory are trusted deployment configuration.
 */
export function createWhitelistHandlers({target,dataDirectory,transport}){
  if(target?.server!=='VoiceSurvival'||!uuid(target.worldId)||!isAbsolute(dataDirectory)||typeof transport!=='function')
    throw Error('Invalid whitelist handler configuration');
  const boundTarget=Object.freeze({server:target.server,worldId:target.worldId});
  const request=(profile,extra={})=>({version:1,nonce:randomBytes(16).toString('hex'),target:boundTarget,profile,...extra});
  function inspect(profile){
    const response=transport('inspect',request(profile));
    if(response.status!=='observed'||!response.snapshot||
        response.snapshot.target?.server!==boundTarget.server||response.snapshot.target?.worldId!==boundTarget.worldId||
        response.snapshot.state?.profile?.id!==profile.id||response.snapshot.state?.profile?.name!==profile.name||
        typeof response.snapshot.state?.listed!=='boolean'||typeof response.snapshot.state?.persisted!=='boolean')
      throw Error('Whitelist preconditions unavailable');
    return response.snapshot;
  }
  return Object.fromEntries(['whitelist.add','whitelist.remove'].map(operation=>[operation,{
    capture(parameters,{assertCurrent}){
      validateOperation(operation,parameters);assertCurrent();
      return inspect(cachedProfile(dataDirectory,parameters.player));
    },
    async apply(parameters,{expected,commit,operationId,getEffectDeadline}){
      validateOperation(operation,parameters);
      if(typeof operationId!=='string'||!/^[a-f0-9]{64}$/.test(operationId))throw Error('Invalid whitelist operation identity');
      return commit(admit=>{
        const profile=cachedProfile(dataDirectory,parameters.player);
        const current=inspect(profile);
        return admit(current,()=>{
          // The Java bridge compares the same expected snapshot again on the
          // Minecraft thread and durably records this operation before mutation.
          const result=transport('apply',request(profile,{operation,operationId,expected,
            admissionDeadline:effectDeadline(getEffectDeadline)}));
          if(!['verified','recorded'].includes(result.status)||result.operationId!==operationId)
            throw Error('Whitelist outcome unknown');
          return {operationId,status:result.status};
        });
      });
    },
    verify(parameters,{expected,receipt,assertCurrent}){
      validateOperation(operation,parameters);assertCurrent();
      const profile=cachedProfile(dataDirectory,parameters.player),current=inspect(profile);
      const entries=jsonFile(join(dataDirectory,'whitelist.json')).filter(entry=>entry.uuid===profile.id);
      const wanted=operation==='whitelist.add';
      const persisted=entries.length===1&&entries[0].name===profile.name;
      return {
        verified:expected.state.serverEpoch===current.state.serverEpoch&&
          expected.state.profile.id===profile.id&&expected.state.profile.name===profile.name&&
          ['verified','recorded'].includes(receipt?.status)&&entries.length<=1&&
          current.state.listed===wanted&&current.state.persisted===wanted&&persisted===wanted,
        target:boundTarget,
        observation:{profile,listed:current.state.listed,persisted,serverEpoch:current.state.serverEpoch,
          revision:current.state.revision,method:'server_whitelist_and_independent_disk_read'}
      };
    }
  }]));
}
