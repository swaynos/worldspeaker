import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,realpath,mkdir,writeFile,readFile,rm,readdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {createConfigurationHandlers,configurationValues} from '../../companion/src/administration/configuration-handler.mjs';
import {AdministrativeJournal} from '../../companion/src/administration/journal.mjs';
import {AdministrativeExecutor} from '../../companion/src/administration/execution.mjs';
import {createComposeRenderer} from '../../companion/src/administration/compose-renderer.mjs';

const target={server:'VoiceSurvival',worldId:'00000000-0000-4000-8000-000000000001'};
const origin={platform:'discord',guild:'1000000000000000001',channel:'2000000000000000001',
  sender:'323456789012345678',message:'423456789012345678'};
async function fixture(t){
  const root=await realpath(await mkdtemp(join(tmpdir(),'ws-config-'))),state=join(root,'state'),file=join(root,'overlay.json');
  await mkdir(state,{mode:0o700});
  const source={services:{minecraft:{environment:{MAX_PLAYERS:'2',MOTD:'Baseline',SECRET:'PRIVATE_SECRET'},
    image:'unchanged-image'}},'x-unrelated':{keep:true}};
  await writeFile(file,JSON.stringify(source),{mode:0o600});
  const base={VIEW_DISTANCE:'2',SIMULATION_DISTANCE:'2'};
  let running={maxPlayers:2,motd:'Baseline',viewDistance:2,simulationDistance:2},epoch='epoch-1',offline=false;
  const adapter=createConfigurationHandlers({target,overlayFile:file,stateDirectory:state,
    render:document=>({values:configurationValues({...base,...Object.fromEntries(Object.entries(document.services.minecraft.environment)
      .map(([k,v])=>[k,typeof v==='string'?v.replaceAll('$$','$'):v]))}),
      fingerprint:createHash('sha256').update(JSON.stringify([base,document])).digest('hex')}),
    readRuntime(){if(offline)throw Error('PRIVATE_RUNTIME_ERROR');return {epoch,values:running}}});
  const journal=new AdministrativeJournal(join(state,'operations.sqlite'));
  t.after(async()=>{journal.close();await rm(root,{recursive:true,force:true})});
  const engine=new AdministrativeExecutor({journal,target,handlers:adapter.handlers,mutationsEnabled:true});
  const authority={origin,assertCurrent(){},async authorize(){}};
  let message=423456789012345800n;
  return {file,state,source,base,adapter,engine,authority,
    propose:(parameters,slot=0)=>engine.propose({origin,slot,operation:'configuration.set',parameters},authority),
    async execute(plan){
      const confirming={...authority,origin:{...origin,message:String(++message)}};
      await engine.confirm(plan.id,'yes',confirming);return engine.execute(plan.id,confirming);
    },
    activate(values){running=values;epoch='epoch-2'},offline(){offline=true}};
}
test('confirmed configuration is saved atomically but not reported active until runtime readback agrees',async t=>{
  const f=await fixture(t),plan=await f.propose({setting:'maxPlayers',value:4});
  assert.equal(plan.state,'awaiting_confirmation');
  await assert.rejects(f.engine.execute(plan.id,f.authority),/Trusted Discord event required/);
  const result=await f.execute(plan);
  assert.equal(result.state,'verified');
  assert.equal(result.result.evidence.observation.scope,'saved_configuration');
  assert.equal(result.result.evidence.observation.activation,'pending_restart');
  assert.equal(JSON.parse(await readFile(f.file,'utf8')).services.minecraft.environment.MAX_PLAYERS,'4');
  const beforeDuplicate=await readFile(f.file);
  const duplicate=await f.engine.execute(plan.id,{...f.authority,origin:{...origin,message:result.confirmationEvent}});
  assert.equal(duplicate.duplicate,true);assert.deepEqual(await readFile(f.file),beforeDuplicate);
  f.activate({maxPlayers:4,motd:'Baseline',viewDistance:2,simulationDistance:2});
  assert.equal(f.adapter.observe().activation,'active');
});
test('rollback restores only managed values and preserves unrelated current infrastructure/configuration',async t=>{
  const f=await fixture(t),changed=await f.execute(await f.propose({setting:'maxPlayers',value:4}));
  const backup=changed.result.evidence.observation.rollbackId;
  const current=JSON.parse(await readFile(f.file,'utf8'));
  current.services.minecraft.image='new-unrelated-image';current.services.minecraft.environment.SECRET='NEW_PRIVATE_SECRET';
  await writeFile(f.file,JSON.stringify(current));
  const plan=await f.engine.propose({origin,slot:1,operation:'configuration.rollback',parameters:{backup}},f.authority);
  assert.equal((await f.execute(plan)).state,'verified');
  const restored=JSON.parse(await readFile(f.file,'utf8'));
  assert.equal(restored.services.minecraft.environment.MAX_PLAYERS,'2');
  assert.equal(restored.services.minecraft.image,'new-unrelated-image');
  assert.equal(restored.services.minecraft.environment.SECRET,'NEW_PRIVATE_SECRET');
  for(const name of await readdir(f.state)){
    if(name.endsWith('.json'))assert.equal((await readFile(join(f.state,name),'utf8')).includes('PRIVATE_SECRET'),false);
  }
});
test('configuration bounds, infrastructure keys and property-line injection are rejected before writes',async t=>{
  const f=await fixture(t),before=await readFile(f.file);
  for(const parameters of [
    {setting:'maxPlayers',value:0},{setting:'viewDistance',value:33},{setting:'simulationDistance',value:'4'},
    {setting:'motd',value:'Hello\nrcon.password=bad'},{setting:'JAVA_OPTS',value:'-Xmx8G'},
    {setting:'maxPlayers',value:4,path:'/etc/passwd'}
  ])await assert.rejects(f.propose(parameters));
  assert.deepEqual(await readFile(f.file),before);
});
test('Compose dollar interpolation is escaped rather than exposing host environment variables',async t=>{
  const f=await fixture(t),text='Literal ${PRIVATE_HOST_TOKEN}';
  assert.equal((await f.execute(await f.propose({setting:'motd',value:text}))).state,'verified');
  assert.equal(JSON.parse(await readFile(f.file,'utf8')).services.minecraft.environment.MOTD,'Literal $${PRIVATE_HOST_TOKEN}');
  assert.equal(f.adapter.observe().desired.motd,text);
});
test('stale overlay/base revisions and existing writer locks cannot be overwritten',async t=>{
  const f=await fixture(t),plan=await f.propose({setting:'maxPlayers',value:4});
  const edited=JSON.parse(await readFile(f.file,'utf8'));edited['x-user-work']='preserve';
  await writeFile(f.file,JSON.stringify(edited));
  assert.equal((await f.execute(plan)).state,'failed');
  assert.equal(JSON.parse(await readFile(f.file,'utf8'))['x-user-work'],'preserve');
  const next=await f.propose({setting:'maxPlayers',value:4},1);
  f.base.VIEW_DISTANCE='3';
  assert.equal((await f.execute(next)).state,'failed');
  const locked=await f.propose({setting:'maxPlayers',value:4},2);
  await writeFile(f.file+'.worldspeaker.lock','USER_OWNED_LOCK',{mode:0o600});
  assert.equal((await f.execute(locked)).state,'failed');
  assert.equal(await readFile(f.file+'.worldspeaker.lock','utf8'),'USER_OWNED_LOCK');
});
test('runtime unavailability never turns a saved change into an active claim',async t=>{
  const f=await fixture(t);f.offline();
  const result=await f.execute(await f.propose({setting:'maxPlayers',value:4}));
  assert.equal(result.state,'verified');
  assert.equal(result.result.evidence.observation.activation,'unobserved');
});
test('Compose renderer is config-only and decodes escaped container values without exposing unrelated environment',async t=>{
  const root=await realpath(await mkdtemp(join(tmpdir(),'ws-compose-render-')));
  t.after(()=>rm(root,{recursive:true,force:true}));
  let calls=0;
  const render=createComposeRenderer({baseFile:join(root,'base.json'),stateDirectory:root,projectName:'fixture'},
    (program,args)=>{
      calls++;assert.equal(program,'docker');assert.deepEqual(args.slice(-3),['config','--format','json']);
      return JSON.stringify({services:{minecraft:{environment:{MAX_PLAYERS:'4',MOTD:'Literal $${TOKEN}',
        VIEW_DISTANCE:'2',SIMULATION_DISTANCE:'2',PRIVATE_SECRET:'never expose'}}}});
    });
  const observed=render({services:{minecraft:{environment:{}}}});
  assert.equal(observed.values.motd,'Literal ${TOKEN}');assert.equal(calls,1);
  assert.equal(JSON.stringify(observed).includes('never expose'),false);
  assert.deepEqual(await readdir(root),[]);
});
