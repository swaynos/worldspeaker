// Child-process crash fixture only. Never packaged or launched in production.
import {writeFileSync} from 'node:fs';
import {dirname,join} from 'node:path';
import {AdministrativeScheduler} from '../../companion/src/administration/scheduling.mjs';
const path=process.argv[2];
if(!process.send||!path||!dirname(path).split('/').at(-1).startsWith('ws-schedule-'))throw Error('Private crash fixture required');
const binding={guild:'1000000000000000001',channel:'2000000000000000001',agent:'zeus',account:'default'};
const target={server:'VoiceSurvival',worldId:'00000000-0000-4000-8000-000000000001'};
globalThis.fetch=async url=>{
  if(url.endsWith('/channels/'+binding.channel))return Response.json({id:binding.channel,type:0,guild_id:binding.guild,permission_overwrites:[]});
  if(url.endsWith('/guilds/'+binding.guild))return Response.json({id:binding.guild,roles:[{id:binding.guild,permissions:'3072'}]});
  return Response.json({user:{id:'323456789012345678'},roles:[]});
};
const handler={
  capture(){return {target,state:{value:0}}},
  apply(_parameters,{commit}){return commit(admit=>admit({target,state:{value:0}},()=>{writeFileSync(join(dirname(path),'effect-count'),'1');return {applied:true}}))},
  async verify(){process.send({stage:'effect_applied'});await new Promise(()=>{})}
};
process.on('message',()=>{});
await new AdministrativeScheduler({path,binding,target,handlers:{'world.time.set':handler},
  capabilityRevision:'a'.repeat(64),getDiscord:()=>({token:'fixture-only'}),now:()=>2000,enabled:true}).tick();
