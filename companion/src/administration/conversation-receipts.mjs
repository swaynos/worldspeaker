import {DatabaseSync} from 'node:sqlite';
import {constants,openSync,closeSync,lstatSync,realpathSync} from 'node:fs';
import {dirname,resolve} from 'node:path';
import {createHash,randomBytes} from 'node:crypto';

const snowflake=v=>typeof v==='string'&&/^[1-9]\d{16,19}$/.test(v);
function encode(value,depth=0){
  if(depth>10)throw Error('Conversation receipt nesting limit');
  if(value===null||typeof value==='string'||typeof value==='boolean'||typeof value==='number'&&Number.isFinite(value))return value;
  if(Array.isArray(value))return value.map(v=>encode(v,depth+1));
  if(!value||Object.getPrototypeOf(value)!==Object.prototype)throw Error('Invalid conversation receipt');
  const result={};
  for(const key of Reflect.ownKeys(value).sort()){
    const descriptor=Object.getOwnPropertyDescriptor(value,key);
    if(typeof key!=='string'||!descriptor.enumerable||!Object.hasOwn(descriptor,'value')||
        ['__proto__','constructor','prototype'].includes(key))throw Error('Invalid conversation receipt');
    result[key]=encode(descriptor.value,depth+1);
  }
  return result;
}
const json=value=>JSON.stringify(encode(value));
const hash=value=>createHash('sha256').update(json(value)).digest('hex');
export function conversationReceiptIdentity(binding,origin){
  if(!origin||origin.platform!=='discord'||origin.guild!==binding.guild||origin.channel!==binding.channel||
      !['guild','channel','sender','message'].every(k=>snowflake(origin[k])))throw Error('Native conversation origin unavailable');
  return hash([Object.fromEntries(['agent','account','guild','channel'].map(k=>[k,binding[k]])),
    Object.fromEntries(['platform','guild','channel','sender','message'].map(k=>[k,origin[k]])),0]);
}

/**
 * Shared durable native-event slot across operation and schedule namespaces.
 * A reserved/uncertain slot is NEVER replayed automatically. Service ownership,
 * reconciliation and retention are trusted-host concerns, not model tools.
 */
export class ConversationReceipts{
  #db;#binding;#owner=randomBytes(16).toString('hex');
  constructor({path,binding}){
    if(!snowflake(binding?.guild)||!snowflake(binding?.channel)||
        !['agent','account'].every(k=>typeof binding[k]==='string'&&binding[k].length>0&&binding[k].length<=256))
      throw Error('Invalid conversation binding');
    this.#binding=Object.fromEntries(['agent','account','guild','channel'].map(k=>[k,binding[k]]));
    const parent=dirname(resolve(path)),directory=lstatSync(parent);
    if(!directory.isDirectory()||directory.isSymbolicLink()||realpathSync(parent)!==parent||
        directory.uid!==process.getuid()||(directory.mode&0o077))throw Error('Unsafe conversation receipt directory');
    try{closeSync(openSync(path,constants.O_CREAT|constants.O_EXCL|constants.O_WRONLY,0o600))}
    catch(error){if(error.code!=='EEXIST')throw error}
    const file=lstatSync(path);
    if(!file.isFile()||file.isSymbolicLink()||file.uid!==process.getuid()||(file.mode&0o077)||file.nlink!==1)
      throw Error('Unsafe conversation receipt store');
    this.#db=new DatabaseSync(path);
    try{
      this.#db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=0;
        BEGIN IMMEDIATE;
        CREATE TABLE IF NOT EXISTS conversation_binding(singleton INTEGER PRIMARY KEY CHECK(singleton=1),body TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS conversation_receipts(id TEXT PRIMARY KEY,intent TEXT NOT NULL,
          state TEXT NOT NULL,owner TEXT NOT NULL,result TEXT);`);
      const expected=json(this.#binding),previous=this.#db.prepare('SELECT body FROM conversation_binding WHERE singleton=1').get();
      if(previous?.body!==undefined&&previous.body!==expected)throw Error('Conversation receipt binding mismatch');
      if(!previous){
        if(Number(this.#db.prepare('SELECT count(*) n FROM conversation_receipts').get().n))throw Error('Unbound conversation receipts');
        this.#db.prepare('INSERT INTO conversation_binding VALUES(1,?)').run(expected);
      }
      this.#db.exec('COMMIT');
    }catch(error){
      if(this.#db.isTransaction)this.#db.exec('ROLLBACK');
      this.#db.close();throw error;
    }
  }
  #identity(origin){
    return conversationReceiptIdentity(this.#binding,origin);
  }
  get(origin){
    const row=this.#db.prepare('SELECT * FROM conversation_receipts WHERE id=?').get(this.#identity(origin));
    return row?{id:row.id,intent:JSON.parse(row.intent),state:row.state,
      result:row.result===null?null:JSON.parse(row.result)}:undefined;
  }
  assertBinding(binding){
    if(json(Object.fromEntries(['agent','account','guild','channel'].map(k=>[k,binding?.[k]])))!==json(this.#binding))
      throw Error('Conversation receipt binding mismatch');
  }
  reserve(origin,intent){
    const identity=this.#identity(origin),body=json(intent);
    if(Buffer.byteLength(body)>4096)throw Error('Conversation intent limit');
    this.#db.exec('BEGIN IMMEDIATE');
    try{
      const previous=this.get(origin);
      if(previous){
        if(json(previous.intent)!==body)throw Error('Native conversation event already bound');
        this.#db.exec('COMMIT');return {...previous,duplicate:true};
      }
      if(Number(this.#db.prepare('SELECT count(*) n FROM conversation_receipts').get().n)>=4096)
        throw Error('Conversation receipt capacity reached');
      this.#db.prepare("INSERT INTO conversation_receipts VALUES(?,?,'reserved',?,NULL)").run(identity,body,this.#owner);
      this.#db.exec('COMMIT');return {...this.get(origin),duplicate:false};
    }catch(error){if(this.#db.isTransaction)this.#db.exec('ROLLBACK');throw error}
  }
  finish(origin,result){
    const body=json(result);
    if(Buffer.byteLength(body)>16384)throw Error('Conversation result limit');
    if(this.#db.prepare("UPDATE conversation_receipts SET state='recorded',result=? WHERE id=? AND owner=? AND state='reserved'")
      .run(body,this.#identity(origin),this.#owner).changes!==1)throw Error('Conversation receipt not owned');
    return this.get(origin);
  }
  close(){this.#db.close()}
}
