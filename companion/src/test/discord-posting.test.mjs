import test from 'node:test';
import assert from 'node:assert/strict';
import {mayPost} from '../discord-admin.mjs';
const [id,a,b,user,other]=Array.from({length:5},(_,i)=>String(100000000000000000n+BigInt(i)));
const guild={id,roles:[{id,permissions:'3072'},{id:a,permissions:'0'},{id:b,permissions:'0'}]};
const member={user:{id:user},roles:[a,b]};
const rule=(id,allow,deny,type=0)=>({id,allow:String(allow),deny:String(deny),type});
const check=(rules,m=member,g=guild)=>mayPost({type:0,guild_id:id,permission_overwrites:rules},g,m,user);
test('Discord role allows beat sibling denies but not a member deny or missing view',()=>{
 const rules=[rule(id,0,2048),rule(a,2048,0),rule(b,0,2048)];
 assert.equal(check(rules),true);
 assert.equal(check([...rules].reverse()),true);
 assert.equal(check(rules,{...member,roles:[b]}),false);
 assert.equal(check([...rules,rule(user,0,2048,1)]),false);
 assert.equal(check([...rules,rule(user,0,1024,1)]),false);
 assert.equal(check([...rules,rule(other,0,2048,1)]),true);
});
test('Discord rejects nonhuman, pending, timed-out, stale and foreign identities',()=>{
 for(const delta of [{user:{id:user,bot:true}},{user:{id:user,system:true}},{pending:true},{roles:[other]},
   {communication_disabled_until:'invalid'},{user:{id:other}}]) assert.equal(check([],{...member,...delta}),false);
 assert.equal(check([],member,{...guild,id:other}),false);
});
test('Discord owner and administrator retain implicit posting rights',()=>{
 const deny=[rule(user,0,3072,1)];
 assert.equal(check(deny,member,{...guild,owner_id:user}),true);
 assert.equal(check(deny,member,{...guild,roles:[...guild.roles.slice(0,2),{id:b,permissions:'8'}]}),true);
});
