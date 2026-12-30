import Ajv from 'ajv';

const player={type:'string',pattern:'^(?:[A-Za-z0-9_]{1,16}|[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})$'};
const policyUuid={type:'string',pattern:'^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$'};
const resource={type:'string',maxLength:96,pattern:'^[a-z0-9_.-]+:[a-z0-9_./-]+$'};
const integer=(minimum,maximum)=>({type:'integer',minimum,maximum});
const position={type:'object',additionalProperties:false,required:['x','y','z'],properties:{
  x:{type:'number',minimum:-29999984,maximum:29999984},
  y:{type:'number',minimum:-29999984,maximum:29999984},
  z:{type:'number',minimum:-29999984,maximum:29999984}
}};
const reason={type:'string',minLength:1,maxLength:160,pattern:'^[^\\u0000-\\u001f\\u007f]*$'};
const definitions=[
  ['whitelist.add',false,{player}],
  ['whitelist.remove',false,{player}],
  ['player.kick',false,{player,reason},['player']],
  ['player.ban',true,{player,reason},['player']],
  ['player.unban',false,{player}],
  ['player.operator.grant',true,{player}],
  ['player.operator.revoke',false,{player}],
  ['player.gamemode',false,{player,mode:{enum:['survival','creative','adventure','spectator']}}],
  ['player.teleport',false,{player,dimension:resource,position}],
  ['player.teleport_to_player',false,{player,destination:player}],
  ['player.experience.add',false,{player,amount:integer(0,100000),unit:{enum:['points','levels']}}],
  ['player.experience.set',true,{player,amount:integer(0,100000),unit:{enum:['points','levels']}}],
  ['player.effect.apply',true,{player,effect:resource,durationSeconds:integer(1,1200),
    amplifier:integer(0,4),hideParticles:{type:'boolean'}}],
  ['player.effect.clear',true,{player,effect:resource},['player']],
  ['player.spawn.set',true,{player,dimension:resource,position:{type:'object',additionalProperties:false,
    required:['x','y','z'],properties:{x:integer(-29999984,29999984),y:integer(-29999984,29999984),z:integer(-29999984,29999984)}}}],
  ['inventory.give',false,{player,item:resource,count:integer(1,2147483647)}],
  ['inventory.remove',true,{player,item:resource,count:integer(1,2147483647)}],
  ['inventory.clear',true,{player}],
  ['world.time.set',false,{dimension:resource,ticks:integer(0,2147483647)}],
  ['world.weather.set',false,{dimension:resource,weather:{enum:['clear','rain','thunder']},
    durationSeconds:integer(1,1000000)},['dimension','weather']],
  ['world.difficulty.set',true,{difficulty:{enum:['peaceful','easy','normal','hard']}}],
  ['world.gamerule.set',true,{
    rule:{type:'string',maxLength:96,pattern:'^[A-Za-z][A-Za-z0-9_.:-]*$'},
    value:{anyOf:[{type:'boolean'},integer(-2147483648,2147483647)]}
  }],
  ['world.spawn.set',true,{dimension:resource,position:{type:'object',additionalProperties:false,required:['x','y','z'],
    properties:{x:integer(-29999984,29999984),y:integer(-29999984,29999984),z:integer(-29999984,29999984)}}}],
  ['world.border.set',true,{dimension:resource,diameter:{type:'number',minimum:1,maximum:59999968},
    transitionSeconds:integer(0,300)}],
  ['world.save',false,{}],
  ['economy.prohibition.set',true,{item:resource,direction:{enum:['offering','reward','both']},prohibited:{type:'boolean'}}],
  ['worldspeaker.conversation.set',true,{mode:{enum:['listed','all_authenticated']},
    players:{type:'array',maxItems:32,uniqueItems:true,items:policyUuid}}],
  ['worldspeaker.access.denial.set',true,{
    ability:{enum:['worldspeaker.core.observe_player','worldspeaker.core.strike_lightning']},denied:{type:'boolean'}}],
  ['worldspeaker.policy.rollback',true,{backup:{type:'string',pattern:'^[a-f0-9]{64}$'}}],
  ['configuration.set',true,{
    setting:{enum:['maxPlayers','motd','viewDistance','simulationDistance']},
    value:{anyOf:[{type:'integer'},{type:'string',minLength:1,maxLength:160}]}
  }],
  ['configuration.rollback',true,{backup:{type:'string',pattern:'^[a-f0-9]{64}$'}}],
  ['lifecycle.stop',true,{}],
  ['lifecycle.start',true,{}],
  ['lifecycle.restart',true,{}],
  ['backup.create',true,{}],
  ['backup.verify',false,{backup:{type:'string',pattern:'^[a-f0-9]{64}$'}}],
  ['backup.restore_isolated',true,{backup:{type:'string',pattern:'^[a-f0-9]{64}$'}}]
];

function freeze(value){
  if(value&&typeof value==='object'){
    for(const item of Object.values(value))freeze(item);
    Object.freeze(value);
  }
  return value;
}
function plain(value,depth=0){
  if(depth>8)throw Error('Administrative parameter nesting limit');
  if(value===null||typeof value==='string'||typeof value==='boolean')return value;
  if(typeof value==='number'&&Number.isFinite(value))return value;
  if(Array.isArray(value)){
    if(Object.getPrototypeOf(value)!==Array.prototype||value.length>32||
        Reflect.ownKeys(value).length!==value.length+1)throw Error('Dense bounded administrative array required');
    return Array.from({length:value.length},(_,index)=>{
      const row=Object.getOwnPropertyDescriptor(value,String(index));
      if(!row||!row.enumerable||!Object.hasOwn(row,'value'))throw Error('Plain administrative array required');
      return plain(row.value,depth+1);
    });
  }
  if(!value||typeof value!=='object'||Array.isArray(value)||Object.getPrototypeOf(value)!==Object.prototype)
    throw Error('Plain administrative parameters required');
  const entries=Reflect.ownKeys(value).map(key=>{
    const descriptor=Object.getOwnPropertyDescriptor(value,key);
    if(typeof key!=='string'||!descriptor.enumerable||!Object.hasOwn(descriptor,'value'))
      throw Error('Plain administrative parameters required');
    return [key,plain(descriptor.value,depth+1)];
  });
  return Object.fromEntries(entries);
}
const ajv=new Ajv({allErrors:false,coerceTypes:false,useDefaults:false,removeAdditional:false,strict:true});
const entries=new Map(definitions.map(([name,requiresConfirmation,properties,required=Object.keys(properties)])=>{
  const schema=freeze({type:'object',additionalProperties:false,properties,required});
  return [name,{name,requiresConfirmation,schema,validate:ajv.compile(schema)}];
}));

/**
 * Structural validation only. Registered handlers must additionally resolve
 * current player UUIDs, registry membership, world bounds, capacity and state.
 * A catalogue entry is not an installed capability or an execution permission.
 */
export function validateOperation(name,parameters){
  const definition=entries.get(name);
  if(!definition)throw Error('Unsupported administrative operation');
  const argumentsCopy=plain(parameters);
  if(!definition.validate(argumentsCopy))throw Error('Invalid administrative parameters');
  return freeze({operation:name,parameters:argumentsCopy,requiresConfirmation:definition.requiresConfirmation});
}

export const operationCatalogue=freeze([...entries.values()].map(({name,requiresConfirmation,schema})=>
  ({name,requiresConfirmation,parameters:schema})));
