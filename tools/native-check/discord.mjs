import {setDiscordRuntime} from './node_modules/@openclaw/discord/dist/runtime-setter-api.js';
import {createChannelIngressResolver} from 'openclaw/plugin-sdk/channel-ingress-runtime';
setDiscordRuntime({channel:{inbound:{ingress:{createResolver:createChannelIngressResolver}}}});
import {createDiscordNativeCommand} from './node_modules/@openclaw/discord/dist/runtime-api.js';
import {createPluginCommandRuntime} from 'openclaw/plugin-sdk/plugin-command-runtime';
import {d as scope} from './node_modules/openclaw/dist/gateway-request-scope-BKZgrQfW.mjs';
import plugin from './node_modules/@worldspeaker/openclaw-channel/dist/native.mjs';
import {pathToFileURL} from 'node:url';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFileSync,writeFileSync,chmodSync} from 'node:fs';

import {join} from 'node:path';
import {X509Certificate} from 'node:crypto';
const source=process.env.WS_SOURCE;
const {adminServer}=await import(pathToFileURL(join(source,'economy/src/admin.mjs')));
const d=process.env.HOME,root=join(d,'fixture');
assert.equal(process.env.OPENCLAW_CONFIG_PATH,join(d,'config.json'));
assert.equal(process.versions.node,'24.22.1');
const restricted=process.argv[2]==='restricted';
execFileSync(process.execPath,[join(source,'economy/test/prepare-player-runtime.mjs'),root]);
 const ssl=(...args)=>execFileSync('openssl',args,{cwd:d,stdio:'pipe'});
 writeFileSync(join(d,'conf'),'[req]\ndistinguished_name=dn\n[dn]\n[ca]\nbasicConstraints=critical,CA:TRUE\n[leaf]\nsubjectAltName=IP:127.0.0.1\nbasicConstraints=CA:FALSE\n');
 ssl('req','-new','-x509','-newkey','rsa:2048','-nodes','-days','1','-subj','/CN=FixtureCA','-config','conf','-extensions','ca','-out','ca.pem','-keyout','ca.key');
 for(const who of ['server','client']){
  ssl('req','-new','-newkey','rsa:2048','-nodes','-subj',`/CN=${who}`,'-out',who+'.csr','-keyout',who+'.key');
  ssl('x509','-req','-in',who+'.csr','-CA','ca.pem','-CAkey','ca.key','-set_serial',who==='server'?'1':'2','-days','1','-extfile','conf','-extensions','leaf','-out',who+'.pem');
 }
 const read=n=>readFileSync(join(d,n));
 for(const n of ['client.key','client.pem','ca.pem'])chmodSync(join(d,n),0o600);
 const server=adminServer(root,{cert:read('server.pem'),key:read('server.key'),ca:read('ca.pem'),clientFingerprint:new X509Certificate(read('client.pem')).fingerprint256});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
try {
 let requests=0;server.on('request',()=>requests++);
const channel='123456789012345678',guild='234567890123456789',sender='345678901234567890';
const other='523456789012345678',blocked='623456789012345678';let agentCalls=0;
const cfg={channels:{discord:{enabled:true,token:'fixture-only',groupPolicy:'allowlist',guilds:{[guild]:{channels:{[channel]:{allow:true,users:restricted?[sender,"723456789012345678"]:undefined},[other]:{allow:true},[blocked]:{enabled:false,allow:false}}}}}},agents:{entries:{admin:{workspace:process.env.HOME+'/admin'}}},bindings:[{agentId:'admin',match:{channel:'discord',accountId:'default'}}]};
let overrides=[], timedOut=false, unavailable=false;
const originalFetch=globalThis.fetch;
globalThis.fetch=async (url,opts)=>{
 if(typeof url!=='string'||!url.startsWith('https://discord.com/api/v10/')) return originalFetch(url,opts);
 assert.equal(opts.headers.Authorization,'Bot fixture-only');
 if(unavailable)return new Response(null,{status:429});
 if(url.endsWith('/channels/'+channel))return Response.json({id:channel,type:0,guild_id:guild,permission_overwrites:overrides});
 if(url.endsWith('/guilds/'+guild))return Response.json({id:guild,roles:[{id:guild,permissions:'3072'}]});
 if(url.includes('/members/'))return Response.json({user:{id:url.split('/').at(-1)},roles:[],communication_disabled_until:timedOut?'2099-01-01T00:00:00Z':null});
 throw Error('unexpected path');
};
writeFileSync(process.env.OPENCLAW_CONFIG_PATH,JSON.stringify(cfg));
const registry={commands:[],channels:[],plugins:[]};
plugin.register({config:cfg,registrationMode:'full',pluginConfig:{administration:{account:'default',channel,identity:d,endpoint:`https://127.0.0.1:${server.address().port}/v1/economy`}},registerChannel(){},registerTool(){},registerCommand(command){registry.commands.push({command,pluginId:'worldspeaker',pluginName:'Worldspeaker'})}});
await scope(registry,async()=>{
 const command=createPluginCommandRuntime().listNativeCandidates('discord').find(c=>c.name==='wsadmin');console.log('candidate',command?.name);
 assert.equal(command.requireAuth,false,'plugin must not add a sender allowlist to the human posting policy');
 async function direct(body,extra={}){
  const dispatch=command.prepareDispatch(body);assert.equal(dispatch.kind,'plugin');
  return dispatch.execute({senderId:'823456789012345678',channel:'discord',channelId:channel,
   isAuthorizedSender:false,accountId:'default',from:`discord:channel:${channel}`,config:cfg,...extra});
 }
 let directStart=requests;
 assert.match((await direct('inspect minecraft:diamond')).text,/1 DE.*valued/);assert.equal(requests-directStart,1);
 directStart=requests;overrides=[{id:'823456789012345678',type:1,allow:'0',deny:'2048'}];
 assert.match((await direct('prohibit minecraft:diamond')).text,/Posting permission unavailable/);
 assert.equal(requests-directStart,0);overrides=[];
 assert.equal((await direct('inspect minecraft:diamond',{gatewayClientScopes:[]})).text,'Unavailable here.');
 assert.equal(requests-directStart,0);assert.equal(agentCalls,0);
 console.log('PASS actual SDK admits current human posting rights with false sender-list flag, revokes access and rejects internal caller');

 const native=createDiscordNativeCommand({cfg,discordConfig:cfg.channels.discord,command,accountId:'default',sessionPrefix:'discord:slash',threadBindings:{getByThreadId(){},listBindings(){return []}},ephemeralDefault:true,dispatchReplyFromConfig(){agentCalls++;throw Error('unexpected agent dispatch')}});
 const replies=[];let arg='inspect minecraft:diamond';
 const interaction={id:'456789012345678901',client:{rest:{}},rawData:{channel_id:channel,member:{roles:[]}},user:{id:sender,username:'tester'},guild:{id:guild,name:'fixture'},channel:{id:channel,type:0,name:'admin'},options:{getString:()=>arg},async defer(){},async followUp(p){replies.push(p.content)},async reply(p){replies.push(p.content)},async editReply(p){replies.push(p.content)}};
 assert.equal(createPluginCommandRuntime().listNativeCandidates('worldspeaker').some(c=>c.name==='wsadmin'),false);
 async function invoke(id,user,body,expected,delta){
  arg=body;const start=requests;replies.length=0;
  interaction.id=String(BigInt(interaction.id)+1n);interaction.channel.id=id;interaction.rawData.channel_id=id;interaction.user.id=user;
  await native.run(interaction);console.log('result',replies[0],requests-start);assert.equal(requests-start,delta);assert.equal(replies.length,1);assert.match(replies[0],expected);assert.equal(agentCalls,0);
 }
 await invoke(channel,sender,'inspect minecraft:diamond',/1 DE.*valued/,1);
 overrides=[{id:guild,type:0,allow:'0',deny:'2048'}];
 await invoke(channel,sender,'prohibit minecraft:diamond',/Posting permission unavailable/,0);
 await invoke(channel,sender,'memory forget 00000000-0000-4000-8000-000000000001',/Posting permission unavailable/,0);
 overrides.push({id:sender,type:1,allow:'2048',deny:'0'});
 await invoke(channel,sender,'inspect minecraft:diamond',/1 DE.*valued/,1);
 timedOut=true;await invoke(channel,sender,'refresh',/Posting permission unavailable/,0);timedOut=false;
 overrides=[];unavailable=true;await invoke(channel,sender,'status',/Posting permission unavailable/,0);unavailable=false;
 if(restricted){
  await invoke(channel,"823456789012345678","prohibit minecraft:diamond",/not authorized|not allowed/i,0);
  console.log('HOST POLICY INCOMPATIBLE: a configured sender allowlist rejects a current poster before Worldspeaker; no bypass attempted');
 }else await invoke(channel,'823456789012345678','inspect minecraft:diamond',/1 DE.*valued/,1);
 await invoke(other,sender,'prohibit minecraft:diamond',/Unavailable here/,0);
 await invoke(blocked,sender,'prohibit minecraft:diamond',/not allowed|not authorized|disabled/i,0);
 await invoke(channel,'723456789012345678','prohibit minecraft:diamond',/prohibited in both/,1);
 await invoke(channel,sender,'inspect minecraft:diamond',/Offering: prohibited. Reward: prohibited/,1);
 await invoke(channel,sender,'recalculate',/Historical only\./,1);
 const previous=replies[0].match(/inputs: ([a-f0-9]{64})/)[1];
 await invoke(other,sender,'refresh',/Unavailable here/,0);
 await invoke(channel,sender,'refresh',/^Built [a-f0-9]{64}\./,1);
 const draft=replies[0].split(' ')[1].slice(0,-1);
 assert.notEqual(draft,previous);
 if(restricted) await invoke(channel,'823456789012345678','activate '+draft,/not authorized|not allowed/i,0);
 await invoke(channel,sender,'activate '+previous,/Outcome unverified/,1);
 await invoke(channel,sender,'activate '+draft,new RegExp('^Operator selection '+draft+'[.] Minecraft adoption: unconfirmed[.]$'),1);
 await invoke(channel,sender,'recalculate',new RegExp(draft+'[.] Current[.]'),1);
 await invoke(channel,sender,'inspect minecraft:diamond',/Offering: prohibited. Reward: prohibited/,1);
 await invoke(channel,sender,'status',new RegExp(draft+'.*Previous: '+previous),1);
 await invoke(other,sender,'prefer minecraft:iron_ingot 2 1/2 none',/Unavailable here/,0);
 await invoke(channel,sender,'prefer minecraft:diamond 1 4 both',/Outcome unverified/,1);
 await invoke(channel,sender,'prefer minecraft:iron_ingot 2 1/2 none',/^Saved 2/,1);
 await invoke(channel,sender,'refresh',/^Built /,1);
 const changed=replies[0].split(' ')[1].slice(0,-1);
 await invoke(channel,sender,`compare ${draft} ${changed}`,/iron_ingot: 1\/8 to 1\/4/,1);
 await invoke(channel,sender,'activate '+changed,/^Operator selection /,1);
 await invoke(channel,sender,'inspect minecraft:iron_ingot',/1\/4 DE/,1);
 await invoke(channel,sender,`rollback ${changed} ${draft}`,/Outcome unverified/,1);
 await invoke(channel,sender,'unprefer minecraft:iron_ingot',/^Removed /,1);
 await invoke(channel,sender,`rollback ${draft} ${changed}`,/Outcome unverified/,1);
 await invoke(channel,sender,`rollback ${changed} ${draft}`,new RegExp('^Operator restored '+draft+'[.] Minecraft adoption: unconfirmed[.]$'),1);
 await invoke(channel,sender,'inspect minecraft:iron_ingot',/1\/8 DE/,1);
 await invoke(channel,sender,'permit minecraft:diamond reward',/cleared for reward/,1);
 await invoke(channel,sender,'inspect minecraft:diamond',/Offering: prohibited. Reward: valued/,1);
 await invoke(channel,sender,'permit minecraft:diamond offering',/cleared for offering/,1);
 await invoke(channel,sender,'prohibit minecraft:diamond reward',/prohibited in reward/,1);
 await invoke(channel,sender,'inspect minecraft:diamond',/Offering: valued. Reward: prohibited/,1);
 await invoke(channel,sender,'permit minecraft:diamond both',/cleared for both/,1);
 await invoke(channel,sender,'inspect minecraft:diamond',/Offering: valued. Reward: valued/,1);
 console.log(`PASS ${process.argv[2]} no agent dispatch; no Worldspeaker command candidate`);
});

} finally { server.close(); }
