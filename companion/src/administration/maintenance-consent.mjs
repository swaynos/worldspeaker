import {DatabaseSync} from 'node:sqlite';
import {performance} from 'node:perf_hooks';
import {ConversationReceipts,conversationReceiptIdentity} from './conversation-receipts.mjs';
import {discordAuthority} from './discord-authority.mjs';
import {currentPoster} from '../discord-admin.mjs';
import {receiptExecutionRecord} from './execution-receipt.mjs';
import {maintenanceDelegation,maintenanceDigest} from './maintenance-jobs.mjs';
import {validateOperation} from './operation-catalogue.mjs';
import {conversationExact,conversationId} from './conversation-wire.mjs';

/** gateway-host-only native consent registry. This is NOT an arbitrary user lookup. */
export class MaintenanceConsent{
  #receipts;#db;#binding;#target;#revision;#getDiscord;#enabled;#clock;
  constructor({path,binding,target,capabilityRevision,getDiscord,enabled=false,now=Date.now}){
    if(target?.server!=='VoiceSurvival'||typeof target.worldId!=='string'||!conversationId(capabilityRevision)||
        typeof getDiscord!=='function'||typeof enabled!=='boolean'||typeof now!=='function')throw Error('Invalid maintenance consent binding');
    this.#receipts=new ConversationReceipts({path,binding});this.#db=new DatabaseSync(path);
    this.#db.exec(`PRAGMA synchronous=FULL; PRAGMA busy_timeout=0;
      CREATE TABLE IF NOT EXISTS maintenance_permission_nonces(nonce TEXT PRIMARY KEY,digest TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS maintenance_consent_clock(singleton INTEGER PRIMARY KEY,at INTEGER NOT NULL);`);
    this.#binding={...binding};this.#target={server:target.server,worldId:target.worldId};
    this.#revision=capabilityRevision;this.#getDiscord=getDiscord;this.#enabled=enabled;this.#clock=now;
  }
  #now(){
    const at=this.#clock();
    if(!Number.isSafeInteger(at)||at<0||at>Number.MAX_SAFE_INTEGER-300000)throw Error('Invalid maintenance consent clock');
    this.#db.prepare(`INSERT INTO maintenance_consent_clock VALUES(1,?)
      ON CONFLICT(singleton) DO UPDATE SET at=MAX(at,excluded.at)`).run(at);
    return Number(this.#db.prepare('SELECT at FROM maintenance_consent_clock WHERE singleton=1').get().at);
  }
  async register({context,events,result}){
    if(!this.#enabled)throw Error('Maintenance consent provider disabled');
    const human=discordAuthority(context,this.#binding,this.#getDiscord),native=events.resolve(context);
    if(!human)throw Error('Native maintenance consent unavailable');
    const guard=()=>{human.assertCurrent();native.assertCurrent()};
    guard();await human.authorize();guard();
    const prepared=receiptExecutionRecord(result,{maintenance:true}),plan=validateOperation(prepared.operation,prepared.parameters.arguments);
    const origin=Object.fromEntries(['platform','guild','channel','sender','message'].map(key=>[key,native.origin[key]]));
    const required={...prepared.origin,message:plan.requiresConfirmation?prepared.confirmationEvent:prepared.origin.message};
    if(!Object.keys(origin).every(key=>origin[key]===required[key])||
        JSON.stringify(prepared.parameters.precondition.target)!==JSON.stringify(this.#target))throw Error('Maintenance consent event mismatch');
    const delegation=maintenanceDelegation({prepared,origin,target:this.#target,capabilityRevision:this.#revision,
      receiptDigest:conversationReceiptIdentity(this.#binding,origin)});
    const at=this.#now(),expires=Math.min(at+300000,plan.requiresConfirmation?prepared.expires:at+300000);
    if(!Number.isSafeInteger(expires)||expires<=at)throw Error('Maintenance consent expired');
    const digest=maintenanceDigest(delegation),existing=this.#receipts.reserve(origin,{kind:'maintenance_consent',digest});
    if(existing.duplicate){
      if(existing.state!=='recorded')throw Error('Maintenance consent outcome uncertain');
      return existing.result;
    }
    guard();
    const consent={delegation,digest,expires};
    this.#receipts.finish(origin,consent);return consent;
  }
  async authorize(request,{assertCurrent=()=>{},signal}={}){
    conversationExact(request,['version','delegation','digest','nonce']);
    if(request.version!==1||!conversationId(request.digest)||!conversationId(request.nonce)||
        maintenanceDigest(request.delegation)!==request.digest)throw Error('Invalid maintenance permission request');
    const base={version:1,allowed:false,digest:request.digest,nonce:request.nonce};
    if(!this.#enabled)return base;
    assertCurrent();
    const stored=this.#receipts.get(request.delegation.origin);
    if(stored?.state!=='recorded'||stored.result.digest!==request.digest||
        stored.result.expires<=this.#now()||stored.result.delegation.capabilityRevision!==this.#revision||
        JSON.stringify(stored.result.delegation.target)!==JSON.stringify(this.#target))return base;
    try{
      if(Number(this.#db.prepare('SELECT count(*) n FROM maintenance_permission_nonces').get().n)>=4096)return base;
      this.#db.prepare('INSERT INTO maintenance_permission_nonces VALUES(?,?)').run(request.nonce,request.digest);
    }catch{return base}
    const began=performance.now(),abort=AbortSignal.any([AbortSignal.timeout(1000),...(signal?[signal]:[])]);
    if(abort.aborted)return base;
    const allowed=await new Promise((resolve,reject)=>{
      const stop=()=>reject(Error('Maintenance permission expired'));
      abort.addEventListener('abort',stop,{once:true});
      currentPoster(this.#getDiscord(),this.#binding,stored.result.delegation.origin.sender,{signal:abort})
        .then(resolve,reject).finally(()=>abort.removeEventListener('abort',stop));
    });
    assertCurrent();
    return {...base,allowed:allowed===true&&!abort.aborted&&performance.now()-began<1000&&stored.result.expires>this.#now()};
  }
  close(){this.#db.close();this.#receipts.close()}
}
