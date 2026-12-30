import test from 'node:test';
import assert from 'node:assert/strict';
import {currentPoster} from '../discord-admin.mjs';

const channel='2000000000000000001', guild='1000000000000000001', sender='323456789012345678';
const discord={token:'fixture-only'};
const cfg={account:'default',channel,guild};

function responses(t,{actualGuild=guild,posting=true}={}){
  let reads=0;
  t.mock.method(globalThis,'fetch',async url=>{
    reads++;
    if(url.endsWith('/channels/'+channel))return Response.json({id:channel,type:0,guild_id:actualGuild,permission_overwrites:[]});
    if(url.endsWith('/guilds/'+actualGuild))return Response.json({id:actualGuild,roles:[{id:actualGuild,permissions:posting?'3072':'1024'}]});
    if(url.endsWith('/members/'+sender))return Response.json({user:{id:sender},roles:[]});
    throw Error('Unexpected request');
  });
  return ()=>reads;
}

test('the common posting verifier is reusable by conversational tools',async t=>{
  responses(t);
  assert.equal(await currentPoster(discord,cfg,sender),true);
});

test('an explicit guild binding rejects a channel from another guild before member reads',async t=>{
  const reads=responses(t,{actualGuild:'423456789012345678'});
  assert.equal(await currentPoster(discord,cfg,sender),false);
  assert.equal(reads(),1);
});

test('posting permission is read anew for every operation',async t=>{
  let posting=true,reads=0;
  t.mock.method(globalThis,'fetch',async url=>{
    reads++;
    if(url.endsWith('/channels/'+channel))return Response.json({id:channel,type:0,guild_id:guild,permission_overwrites:[]});
    if(url.endsWith('/guilds/'+guild))return Response.json({id:guild,roles:[{id:guild,permissions:posting?'3072':'1024'}]});
    return Response.json({user:{id:sender},roles:[]});
  });
  assert.equal(await currentPoster(discord,cfg,sender),true);
  posting=false;
  assert.equal(await currentPoster(discord,cfg,sender),false);
  assert.equal(reads,6);
});

test('Discord errors deny authority rather than retaining a previous grant',async t=>{
  t.mock.method(globalThis,'fetch',async()=>new Response('',{status:503}));
  assert.equal(await currentPoster(discord,cfg,sender),false);
});
