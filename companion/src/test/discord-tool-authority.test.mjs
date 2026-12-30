import test from 'node:test';
import assert from 'node:assert/strict';
import {discordAuthority} from '../administration/discord-authority.mjs';

const channel='2000000000000000001',guild='1000000000000000001',sender='323456789012345678';
const binding={channel,guild,account:'default',agent:'zeus'};
function fixture(t){
  let active=true,posting=true,reads=0;
  const ctx={agentId:'zeus',agentAccountId:'default',messageChannel:'discord',nativeChannelId:channel,
    requesterSenderId:sender,runId:'run',sessionId:'session',inputProvenance:{kind:'external_user'},
    assertInvocationCurrent(){if(!active)throw Error('Turn ended')}};
  const config={token:'fixture-only'};
  t.mock.method(globalThis,'fetch',async url=>{
    reads++;
    if(url.endsWith('/channels/'+channel))return Response.json({id:channel,type:0,guild_id:guild,permission_overwrites:[]});
    if(url.endsWith('/guilds/'+guild))return Response.json({id:guild,roles:[{id:guild,permissions:posting?'3072':'1024'}]});
    return Response.json({user:{id:sender},roles:[]});
  });
  return {ctx,config,reads:()=>reads,end:()=>{active=false},revoke:()=>{posting=false}};
}

test('trusted direct Discord tools recheck permission for every handoff',async t=>{
  const f=fixture(t),a=discordAuthority(f.ctx,binding,()=>f.config);
  assert.equal(a.requester.sender,sender);
  await a.authorize();await a.authorize();assert.equal(f.reads(),6);
  f.revoke();await assert.rejects(a.authorize(),/authority unavailable/);
});

test('matching agent or session metadata alone never grants administration',t=>{
  const f=fixture(t);
  for(const delta of [
    {messageChannel:'worldspeaker'},{nativeChannelId:'423456789012345678'},
    {agentAccountId:'other'},{agentId:'main'},{requesterSenderId:undefined},
    {runId:undefined},{sessionId:undefined},{assertInvocationCurrent:undefined},
    {inputProvenance:null},{inputProvenance:{}},{inputProvenance:{kind:'internal_system'}},
    {inputProvenance:{kind:'inter_session'}},{backgroundRun:{sourceSessionKey:'discord-session'}},
    {memoryFlush:{flushId:'flush'}},{conversationRecall:{}}
  ])assert.equal(discordAuthority({...f.ctx,...delta},binding,()=>f.config),undefined,JSON.stringify(delta));
  assert.equal(f.reads(),0);
});

test('stock optional provenance permits construction but still requires live human posting authority',async t=>{
  const f=fixture(t);
  delete f.ctx.inputProvenance;
  const a=discordAuthority(f.ctx,binding,()=>f.config);
  assert.ok(a);
  assert.equal(f.reads(),0,'construction grants no posting permission');
  await a.authorize();
  assert.equal(f.reads(),3);
  f.revoke();
  await assert.rejects(a.authorize(),/authority unavailable/);
  f.end();
  const before=f.reads();
  await assert.rejects(a.authorize(),/Turn ended/);
  assert.equal(f.reads(),before);
});

test('absent provenance cannot replace required native metadata or conceal a background origin',t=>{
  const f=fixture(t);
  delete f.ctx.inputProvenance;
  for(const delta of [
    {requesterSenderId:undefined},{nativeChannelId:undefined},{agentAccountId:undefined},
    {runId:undefined},{sessionId:undefined},{assertInvocationCurrent:undefined},
    {messageChannel:'worldspeaker'},{backgroundRun:{sourceSessionKey:'discord-session'}},
    {memoryFlush:{}},{conversationRecall:{}}
  ])assert.equal(discordAuthority({...f.ctx,...delta},binding,()=>f.config),undefined);
  assert.equal(f.reads(),0);
});

test('absent provenance never admits a Discord bot through the execution check',async t=>{
  const f=fixture(t);
  delete f.ctx.inputProvenance;
  t.mock.method(globalThis,'fetch',async url=>{
    if(url.endsWith('/channels/'+channel))return Response.json({id:channel,type:0,guild_id:guild,permission_overwrites:[]});
    if(url.endsWith('/guilds/'+guild))return Response.json({id:guild,roles:[{id:guild,permissions:'3072'}]});
    return Response.json({user:{id:sender,bot:true},roles:[]});
  });
  await assert.rejects(discordAuthority(f.ctx,binding,()=>f.config).authorize(),/authority unavailable/);
});

test('guild, channel and agent must be explicit configuration rather than inferred',t=>{
  const f=fixture(t);
  for(const field of ['guild','channel','agent','account']){
    assert.equal(discordAuthority(f.ctx,{...binding,[field]:undefined},()=>f.config),undefined);
  }
});

test('a retained authority cannot authorize after the host ends its invocation',async t=>{
  const f=fixture(t),a=discordAuthority(f.ctx,binding,()=>f.config);
  f.end();await assert.rejects(a.authorize(),/Turn ended/);assert.equal(f.reads(),0);
});

test('host authority is rechecked after asynchronous Discord permission reads',async t=>{
  const f=fixture(t),a=discordAuthority(f.ctx,binding,()=>f.config);
  t.mock.method(globalThis,'fetch',async()=>{
    f.end();return new Response('',{status:503});
  });
  await assert.rejects(a.authorize(),/Turn ended/);
});

test('runtime token removal denies the next operation without a cached grant',async t=>{
  const f=fixture(t),a=discordAuthority(f.ctx,binding,()=>f.config);
  await a.authorize();delete f.config.token;
  await assert.rejects(a.authorize(),/authority unavailable/);assert.equal(f.reads(),3);
});

test('changing a captured sender cannot transfer an authority to another user',async t=>{
  const f=fixture(t),a=discordAuthority(f.ctx,binding,()=>f.config);
  f.ctx.requesterSenderId='423456789012345678';
  await assert.rejects(a.authorize(),/authority unavailable/);assert.equal(f.reads(),0);
});

test('factory preparation does not consume an invocation-bound host guard',async t=>{
  const f=fixture(t);
  let executing=false;
  f.ctx.assertInvocationCurrent=()=>{if(!executing)throw Error('No active tool invocation')};
  const a=discordAuthority(f.ctx,binding,()=>f.config);
  assert.ok(a,'eligible tools can be constructed before invocation');
  await assert.rejects(a.authorize(),/No active tool invocation/);
  assert.equal(f.reads(),0);
  executing=true;
  await a.authorize();
  assert.equal(f.reads(),3);
});
