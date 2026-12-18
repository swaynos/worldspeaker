import test from 'node:test';
import assert from 'node:assert/strict';
import {registerAdmin} from '../discord-admin.mjs';
const channel='123456789012345678',guild='223456789012345678',sender='323456789012345678';
const player='00000000-0000-4000-8000-000000000001';
function fixture(t,{posting=true,bot=false}={}){
 let command,removed=0,reads=0;
 t.mock.method(globalThis,'fetch',async url=>{
  reads++;
  if(url.endsWith('/channels/'+channel))return Response.json({id:channel,type:0,guild_id:guild,permission_overwrites:[]});
  if(url.endsWith('/guilds/'+guild))return Response.json({id:guild,roles:[{id:guild,permissions:posting?'3072':'1024'}]});
  if(url.endsWith('/members/'+sender))return Response.json({user:{id:sender,bot},roles:[]});
  throw Error('unexpected request');
 });
 registerAdmin({config:{channels:{discord:{token:'fixture-only'}}},pluginConfig:{administration:{account:'default',channel}},
  registerCommand:value=>command=value},async id=>{assert.equal(id,player);removed++;return true;});
 const ctx={channel:'discord',channelId:channel,accountId:'default',from:'discord:channel:'+channel,senderId:sender,
  isAuthorizedSender:true,args:'memory forget '+player};
 return {command,ctx,removed:()=>removed,reads:()=>reads};
}
test('posting-rights administration must not impose the SDK sender allowlist as a second policy',t=>{
 const f=fixture(t);assert.equal(f.command.requireAuth,false,'the SDK flag means sender allowlist, not Discord identity authentication');
});
test('an authenticated current human poster outside the SDK allowlist can administer',async t=>{
 const f=fixture(t);const result=await f.command.handler({...f.ctx,isAuthorizedSender:false});
 assert.match(result.text,/Active player session removed/,'current channel posting permission is the administration rule');assert.equal(f.removed(),1);
});
test('an allowlist flag cannot authorize a bot or a member without posting rights',async t=>{
 for(const options of [{posting:false},{bot:true}]){
  const f=fixture(t,options);const result=await f.command.handler(f.ctx);
  assert.match(result.text,/unavailable/i);assert.equal(f.removed(),0);
 }
});
test('missing native metadata and internal gateway callers remain ineligible',async t=>{
 const f=fixture(t);
 for(const patch of [{isAuthorizedSender:undefined},{isAuthorizedSender:'true'},{gatewayClientScopes:[]},{channel:'worldspeaker'},
  {channelId:'423456789012345678'},{accountId:'other'},{messageThreadId:'thread'}]){
  assert.equal((await f.command.handler({...f.ctx,...patch})).text,'Unavailable here.');
 }
 assert.equal(f.reads(),0);assert.equal(f.removed(),0);
});
