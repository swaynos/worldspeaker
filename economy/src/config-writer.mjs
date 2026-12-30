import {constants,openSync,closeSync,fstatSync,lstatSync,realpathSync,writeFileSync,fsyncSync,unlinkSync} from 'node:fs';
import {join} from 'node:path';
import {randomBytes} from 'node:crypto';

/** Shared cooperating configuration-writer exclusion. Never steals a stale lock. */
export function configurationWriter(roots){
  const state=roots.state,stat=lstatSync(state);
  if(!stat.isDirectory()||stat.isSymbolicLink()||realpathSync(state)!==state||
      stat.uid!==process.getuid()||(stat.mode&0o077))throw Error('Unsafe economy writer state');
  const path=join(state,'.configuration-writer.lock');
  const fd=openSync(path,constants.O_CREAT|constants.O_EXCL|constants.O_WRONLY|constants.O_NOFOLLOW,0o600);
  const inode=fstatSync(fd).ino;
  let active=true;
  function assertCurrent(){
    const current=lstatSync(path);
    if(!active||current.ino!==inode||current.uid!==process.getuid()||current.nlink!==1)
      throw Error('Economy writer ownership changed');
  }
  function release(){
    if(!active)return;
    try{assertCurrent();unlinkSync(path)}finally{active=false;closeSync(fd)}
    const directory=openSync(state,constants.O_RDONLY);try{fsyncSync(directory)}finally{closeSync(directory)}
  }
  try{
    writeFileSync(fd,JSON.stringify({pid:process.pid,nonce:randomBytes(16).toString('hex')}));fsyncSync(fd);
    const directory=openSync(state,constants.O_RDONLY);try{fsyncSync(directory)}finally{closeSync(directory)}
  }
  catch(error){release();throw error}
  return {assertCurrent,release};
}

export async function withConfigurationWriter(roots,work){
  const lock=configurationWriter(roots);
  try{return await work()}finally{lock.release()}
}
