import test from 'node:test';
import assert from 'node:assert/strict';
import {operationCatalogue,validateOperation} from '../../companion/src/administration/operation-catalogue.mjs';

export const examples={
  'whitelist.add':{player:'Steve'},
  'whitelist.remove':{player:'Steve'},
  'player.kick':{player:'Steve',reason:'Maintenance'},
  'player.ban':{player:'Steve',reason:'Repeated griefing'},
  'player.unban':{player:'Steve'},
  'player.operator.grant':{player:'Steve'},
  'player.operator.revoke':{player:'Steve'},
  'player.gamemode':{player:'Steve',mode:'creative'},
  'player.teleport':{player:'Steve',dimension:'minecraft:overworld',position:{x:12.5,y:70,z:-24}},
  'player.teleport_to_player':{player:'Steve',destination:'Alex'},
  'player.experience.add':{player:'Steve',amount:10,unit:'levels'},
  'player.experience.set':{player:'Steve',amount:0,unit:'points'},
  'player.effect.apply':{player:'Steve',effect:'minecraft:speed',durationSeconds:60,amplifier:1,hideParticles:false},
  'player.effect.clear':{player:'Steve'},
  'player.spawn.set':{player:'Steve',dimension:'minecraft:overworld',position:{x:0,y:70,z:0}},
  'inventory.give':{player:'Steve',item:'minecraft:diamond',count:16},
  'inventory.remove':{player:'Steve',item:'minecraft:diamond',count:16},
  'inventory.clear':{player:'Steve'},
  'world.time.set':{dimension:'minecraft:overworld',ticks:1000},
  'world.weather.set':{dimension:'minecraft:overworld',weather:'clear'},
  'world.difficulty.set':{difficulty:'normal'},
  'world.gamerule.set':{rule:'minecraft:do_fire_tick',value:false},
  'world.spawn.set':{dimension:'minecraft:overworld',position:{x:0,y:70,z:0}},
  'world.border.set':{dimension:'minecraft:overworld',diameter:10000,transitionSeconds:60},
  'world.save':{},
  'economy.prohibition.set':{item:'minecraft:diamond',direction:'offering',prohibited:true},
  'worldspeaker.conversation.set':{mode:'listed',players:['00000000-0000-4000-8000-000000000001']},
  'worldspeaker.access.denial.set':{ability:'worldspeaker.core.observe_player',denied:true},
  'worldspeaker.policy.rollback':{backup:'a'.repeat(64)},
  'configuration.set':{setting:'maxPlayers',value:20},
  'configuration.rollback':{backup:'a'.repeat(64)},
  'lifecycle.stop':{},'lifecycle.start':{},'lifecycle.restart':{},
  'backup.create':{},'backup.verify':{backup:'a'.repeat(64)},'backup.restore_isolated':{backup:'a'.repeat(64)}
};
test('each catalogue operation has an explicit validated example and no implicit arguments',()=>{
  assert.deepEqual(operationCatalogue.map(x=>x.name).sort(),Object.keys(examples).sort());
  for(const entry of operationCatalogue){
    const plan=validateOperation(entry.name,examples[entry.name]);
    assert.equal(plan.operation,entry.name);
    assert.deepEqual(plan.parameters,examples[entry.name]);
    assert.equal(plan.requiresConfirmation,entry.requiresConfirmation);
    assert.throws(()=>validateOperation(entry.name,{...examples[entry.name],command:'op @a'}),/Invalid/);
    assert.throws(()=>validateOperation(entry.name,{...examples[entry.name],requiresConfirmation:false}),/Invalid/);
  }
});
test('confirmation policy is derived from the operation rather than supplied by the model',()=>{
  for(const name of ['player.ban','player.operator.grant','inventory.remove','inventory.clear','world.border.set','world.gamerule.set',
    'player.experience.set','player.effect.apply','player.effect.clear','player.spawn.set','world.difficulty.set','world.spawn.set','economy.prohibition.set',
    'worldspeaker.conversation.set','worldspeaker.access.denial.set','worldspeaker.policy.rollback'])
    assert.equal(validateOperation(name,examples[name]).requiresConfirmation,true);
  assert.equal(validateOperation('inventory.give',examples['inventory.give']).requiresConfirmation,false);
});
test('selectors, command injection, invalid registry syntax and coercion are rejected',()=>{
  for(const player of ['@a','@e[type=player]','Steve\nop Alex','Steve;stop','Steve run op Alex','../../ops.json']){
    assert.throws(()=>validateOperation('whitelist.add',{player}),/Invalid/);
  }
  for(const item of ['minecraft:diamond{count:64}','minecraft:diamond[custom_name="op @a"]','minecraft:stone\nstop','/etc/passwd']){
    assert.throws(()=>validateOperation('inventory.give',{player:'Steve',item,count:1}),/Invalid/);
  }
  for(const count of ['16',0,-1,1.5,Infinity,NaN,2147483648]){
    assert.throws(()=>validateOperation('inventory.give',{player:'Steve',item:'minecraft:diamond',count}));
  }
  for(const name of ['exec','console.run','docker.exec','service.restart','backup.restore'])
    assert.throws(()=>validateOperation(name,{}),/Unsupported/,'not implemented is not a generic command escape hatch');
});
test('nested parameters are bounded, cloned and frozen',()=>{
  const source=structuredClone(examples['player.teleport']);
  const plan=validateOperation('player.teleport',source);
  source.position.x=50;
  assert.equal(plan.parameters.position.x,12.5);
  assert.throws(()=>{plan.parameters.position.x=100},TypeError);
  assert.throws(()=>validateOperation('player.teleport',{...source,position:{x:30000000,y:70,z:0}}),/Invalid/);
  assert.throws(()=>validateOperation('player.teleport',{...source,position:{x:0,y:70,z:0,dimension:'other'}}),/Invalid/);
});
test('non-JSON objects, hidden fields and getters cannot enter validated plans',()=>{
  const hidden={player:'Steve'};Object.defineProperty(hidden,'command',{value:'stop'});
  const getter={};Object.defineProperty(getter,'player',{get(){throw Error('Getter evaluated')},enumerable:true});
  for(const parameters of [hidden,getter,{player:'Steve',[Symbol('command')]:'stop'},Object.create({player:'Steve'}),[],null]){
    assert.throws(()=>validateOperation('whitelist.add',parameters),/Plain|Invalid/);
  }
});
