import {createHash,randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {open,lstat,realpath} from 'node:fs/promises';
import {join,isAbsolute} from 'node:path';

export async function openMemory(root,days,binding,remove,clock=Date.now){
  if(!Number.isInteger(days)||days<1||days>3650||!isAbsolute(root)||await realpath(root)!==root)throw Error('Invalid memory configuration');
  const dir=await lstat(root);
  if(!dir.isDirectory()||dir.uid!==process.getuid()||(dir.mode&0o077))throw Error('Private memory directory required');
  const namespace=createHash('sha256').update(JSON.stringify([binding.serverId,binding.worldId,binding.characterId,binding.agentId])).digest('hex');
  const path=join(root,`worldspeaker-${namespace}.sqlite`);
  try{await (await open(path,'wx',0o600)).close()}catch(e){if(e.code!=='EEXIST')throw e}
  const file=await lstat(path);
  if(!file.isFile()||file.uid!==process.getuid()||file.nlink!==1||(file.mode&0o077))throw Error('Unsafe memory file');
  const db=new DatabaseSync(path);
  db.exec('CREATE TABLE IF NOT EXISTS scopes (id TEXT PRIMARY KEY, epoch TEXT NOT NULL, born INTEGER NOT NULL, revoked INTEGER NOT NULL) STRICT');
  const key=player=>createHash('sha256').update(JSON.stringify([binding.serverId,binding.worldId,binding.characterId,binding.agentId,player])).digest('hex');
  const read=id=>db.prepare('SELECT * FROM scopes WHERE id=?').get(id);
  // Observed expiry is a durable revocation, not a reversible comparison with wall time.
  const expired=row=>{
    if(!row||row.revoked)return true;
    const now=clock();
    if(Number.isSafeInteger(now)&&now>=row.born&&now-row.born<days*86400000)return false;
    db.prepare('UPDATE scopes SET revoked=1 WHERE id=? AND epoch=?').run(row.id,row.epoch);
    return true;
  };
  const busy=new Set();
  async function erase(id){
    const row=read(id);if(!row)return false;
    db.prepare('UPDATE scopes SET revoked=1 WHERE id=?').run(id);
    if(busy.has(id))throw Error('Revoked; cleanup pending');
    busy.add(id);
    try{
      await remove(row.epoch);
      db.prepare('DELETE FROM scopes WHERE id=? AND epoch=?').run(id,row.epoch);
      return true;
    }finally{busy.delete(id)}
  }
  return {
    acquire(player){
      const id=key(player);
      if(busy.has(id))throw Error('Memory busy');
      db.prepare('INSERT OR IGNORE INTO scopes VALUES(?,?,?,0)').run(id,randomUUID(),clock());
      const row=read(id);if(expired(row))throw Error('Memory expired');
      busy.add(id);
      let active=true;
      return {epoch:row.epoch,valid:()=>active&&!expired(read(id)),release(){if(active)busy.delete(id);active=false}};
    },
    forget:player=>erase(key(player)),
    async sweep(){
      let failed=false;
      for(const row of db.prepare('SELECT * FROM scopes').all())if(expired(row)&&!busy.has(row.id)){
        try{await erase(row.id)}catch{failed=true}
      }
      if(failed)throw Error('Memory cleanup pending');
    },
    close(){if(busy.size)throw Error('Memory busy');db.close()}
  };
}
