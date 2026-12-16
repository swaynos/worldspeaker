import {request} from 'node:https';
import {readFile,lstat} from 'node:fs/promises';
import {isAbsolute,join} from 'node:path';

async function invoke(cfg,args) {
  const url=new URL(cfg.endpoint);
  if (url.protocol!=='https:'||url.username||url.password||url.pathname!=='/v1/economy'||url.search||url.hash||!isAbsolute(cfg.identity)) throw Error('configuration');
  const dir=await lstat(cfg.identity);
  if (!dir.isDirectory()||dir.uid!==process.getuid()||(dir.mode&0o077)) throw Error('identity');
  const [ca,cert,key]=await Promise.all(['ca.pem','client.pem','client.key'].map(async name=>{
    const file=join(cfg.identity,name),stat=await lstat(file);
    if (!stat.isFile()||stat.uid!==process.getuid()||stat.nlink!==1||stat.size>16384||(stat.mode&0o077)) throw Error('permissions');
    return readFile(file);
  }));
  return new Promise((resolve,reject)=>{
    const req=request(url,{method:'POST',ca,cert,key,minVersion:'TLSv1.3',agent:false,signal:AbortSignal.timeout(15000)},res=>{
      let text='';
      res.on('error',reject);
      res.on('data',chunk=>{text+=chunk;if(text.length>512)res.destroy(Error('limit'));});
      res.on('end',()=>res.statusCode===200&&text&&!/[\r\n@<>]/.test(text)?resolve(text):reject(Error('response')));
    });
    req.on('error',reject);req.end(args);
  });
}

export function registerAdmin(api) {
  const cfg=api.pluginConfig?.administration;
  if (!cfg) return;
  if (!/^[1-9]\d{16,19}$/.test(cfg.channel)||!cfg.account)throw Error('Invalid Discord administration binding');
  api.registerCommand({name:'wsadmin',channels:['discord'],description:'Inspect items, prohibit exchanges, refresh or activate a catalogue.',acceptsArgs:true,requireAuth:true,
    async handler(ctx){
      if(ctx.channel!=='discord'||ctx.channelId!==cfg.channel||ctx.isAuthorizedSender!==true||ctx.accountId!==cfg.account||
         ctx.from!==`discord:channel:${cfg.channel}`||ctx.messageThreadId!=null||ctx.threadParentId!=null||
         !ctx.senderId||ctx.gatewayClientScopes!=null) return {text:'Unavailable here.'};
      const args=ctx.args?.trim();
      if(!args||args.length>256||!/^(?:refresh|activate [a-f0-9]{64}|recalculate|(?:inspect|prohibit) [a-z0-9_.-]+:[a-z0-9_./-]+)$/.test(args))return {text:'Use inspect <item>, recalculate, prohibit <item>, refresh, or activate <hash>.'};
      try{return {text:await invoke(cfg,args)};}
      catch{return {text:'Outcome unverified. Inspect the current policy before retrying.'};}
    }
  });
}
