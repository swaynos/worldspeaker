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

const snowflake = value => typeof value === 'string' && /^[1-9]\d{16,19}$/.test(value);
const bits = value => {
  if (typeof value !== 'string' || !/^\d{1,24}$/.test(value)) throw Error('permissions');
  return BigInt(value);
};

// Discord guild text channels only. Apply @everyone, aggregate role, then member overrides.
export function mayPost(channel, guild, member, sender) {
  if (!snowflake(sender) || !snowflake(guild.id) || channel.guild_id !== guild.id || channel.type !== 0 ||
      member.user?.id !== sender || member.user.bot || member.user.system || member.pending ||
      !Array.isArray(member.roles) || !Array.isArray(channel.permission_overwrites)) return false;
  const until = member.communication_disabled_until;
  if (until != null && !(Date.parse(until) <= Date.now())) return false;
  const roles = new Map(guild.roles.map(r => [r.id,bits(r.permissions)]));
  const assigned = new Set([guild.id,...member.roles]);
  let permissions = 0n;
  for (const id of assigned) {
    if (!roles.has(id)) return false;
    permissions |= roles.get(id);
  }
  if (sender === guild.owner_id || (permissions & 8n)) return true;
  const layers = Array.from({length:3},()=>({allow:0n,deny:0n}));
  for (const rule of channel.permission_overwrites) {
    if (!snowflake(rule.id) || ![0,1].includes(rule.type)) return false;
    const layer = rule.type === 1 ? (rule.id === sender ? layers[2] : null) :
      rule.id === guild.id ? layers[0] : assigned.has(rule.id) ? layers[1] : null;
    if (layer) {
      layer.allow |= bits(rule.allow);
      layer.deny |= bits(rule.deny);
    }
  }
  for (const {allow,deny} of layers) permissions = (permissions & ~deny) | allow;
  const required = (1n << 10n) | (1n << 11n); // VIEW_CHANNEL and SEND_MESSAGES
  return (permissions & required) === required;
}

export async function currentPoster(discord, cfg, sender, {signal:callerSignal}={}) {
  try {
    if (!snowflake(sender)) return false;
    const account = discord?.accounts?.[cfg.account] ?? (cfg.account === 'default' ? discord : null);
    const token = account?.token;
    if (discord?.enabled === false || account?.enabled === false || typeof token !== 'string' || !token.trim()) return false;
    const signal = AbortSignal.any([AbortSignal.timeout(6000),...(callerSignal?[callerSignal]:[])]);
    if (signal.aborted) return false;
    async function read(path) {
      const response = await fetch('https://discord.com/api/v10/'+path, {signal,redirect:'error',cache:'no-store',
        headers:{Authorization:'Bot '+token.replace(/^Bot /,''),'User-Agent':'DiscordBot (https://openclaw.ai, 1.0)'}});
      if (!response.ok) throw Error('Discord unavailable');
      return response.json();
    }
    const channel = await read('channels/'+cfg.channel);
    if (channel.id !== cfg.channel || channel.type !== 0 || !snowflake(channel.guild_id) ||
        (cfg.guild !== undefined && (!snowflake(cfg.guild) || channel.guild_id !== cfg.guild))) return false;
    const path = 'guilds/'+channel.guild_id;
    const [guild,member] = await Promise.all([read(path),read(path+'/members/'+sender)]);
    return mayPost(channel,guild,member,sender);
  } catch { return false; }
}

export function registerAdmin(api,forget) {
  const cfg=api.pluginConfig?.administration;
  if (!cfg) return;
  if (!/^[1-9]\d{16,19}$/.test(cfg.channel)||!cfg.account)throw Error('Invalid Discord administration binding');
  // The SDK flag is sender-allowlist membership, not Discord identity authentication.
  // Our narrower authority is fresh REST-verified human posting permission below.
  // Stock Discord still enforces its own channel/command admission before dispatch.
  api.registerCommand({name:'wsadmin',channels:['discord'],description:'Manage preferences, restrictions, catalogues and player memory.',acceptsArgs:true,requireAuth:false,
    async handler(ctx){
      if(ctx.channel!=='discord'||ctx.channelId!==cfg.channel||typeof ctx.isAuthorizedSender!=='boolean'||ctx.accountId!==cfg.account||
         ctx.from!==`discord:channel:${cfg.channel}`||ctx.messageThreadId!=null||ctx.threadParentId!=null||
         !ctx.senderId||ctx.gatewayClientScopes!=null) return {text:'Unavailable here.'};
      if (!await currentPoster(api.config?.channels?.discord,cfg,ctx.senderId)) return {text:'Posting permission unavailable.'};
      const args=ctx.args?.trim();
      const match=/^memory forget ([0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})$/.exec(args);
      if(match){
        try{return {text:await forget(match[1])?'Active player session removed. Host archives and backups are retained.':'No managed player session.'};}
        catch{return {text:'Memory removal unverified. Check service status and retry after active turns finish.'};}
      }
      if(!args||args.length>256||!/^(?:status|refresh|activate [a-f0-9]{64}|recalculate|(?:compare|rollback) [a-f0-9]{64} [a-f0-9]{64}|(?:inspect|unprefer|prohibit) [a-z0-9_.-]+:[a-z0-9_./-]+|(?:permit|prohibit) [a-z0-9_.-]+:[a-z0-9_./-]+ (?:offering|reward|both)|prefer [a-z0-9_.-]+:[a-z0-9_./-]+ [1-9][0-9]{0,8} [1-9][0-9]{0,11}(?:\/[1-9][0-9]{0,11})? (?:none|family|recipes|both))$/.test(args))
        return {text:'Use status, inspect ITEM, prefer ITEM COUNT DE none|family|recipes|both, unprefer ITEM, prohibit|permit ITEM offering|reward|both, refresh, recalculate, compare BEFORE AFTER, activate HASH, rollback ACTIVE PREVIOUS, or memory forget UUID.'};
      try{return {text:await invoke(cfg,args)};}
      catch{return {text:'Outcome unverified. Inspect the current policy before retrying.'};}
    }
  });
}
