import {mkdirSync,writeFileSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import {randomBytes} from 'node:crypto';
import {DEPLOYMENT} from '../../companion/src/generated/deployment.ts';
import {loadStartupConfig} from '../../companion/src/startup-config.ts';
import {createStartupPolicyOwner,startupPolicyOperations} from '../../companion/src/administration/startup-policy-owner.mjs';
import {createStartupPolicyHandlers} from '../../companion/src/administration/startup-policy-handler.mjs';
import {AdministrativeJournal} from '../../companion/src/administration/journal.mjs';
import {AdministrativeExecutor} from '../../companion/src/administration/execution.mjs';

export const playerA='00000000-0000-4000-8000-000000000001',playerB='00000000-0000-4000-8000-000000000002';
export async function startupFixture(root,options={}){
  const policy=join(root,'policy'),state=join(root,'state');
  if(options.initialize!==false){
    mkdirSync(policy,{mode:0o700});mkdirSync(state,{mode:0o700});
    const bundle={schemaVersion:1,binding:{serverId:'VoiceSurvival',worldId:'00000000-0000-4000-8000-000000000003',characterId:'zeus',agentId:'zeus'},
      server:{endpoint:'ws://127.0.0.1:65530',acknowledgementTemplate:'Hello {player}',characterDisplayName:'Zeus',
        conversationAllowedPlayers:[playerA],characterAliases:['Thunder'],followupWindowSeconds:20,executionBudgetSeconds:30},
      companion:{bindHost:'127.0.0.1',port:65530,deploymentId:DEPLOYMENT.deploymentId,manifestSha256:DEPLOYMENT.manifestSha256},
      abilityPolicy:{schemaVersion:1,revision:3,grants:[{id:'existing-observe',characterId:'zeus',abilityId:'worldspeaker.core.observe_player',
        contractVersion:1,requesterIds:[playerA],dimensions:['minecraft:overworld']}],
        denials:[{id:'existing-lightning-denial',abilityId:'worldspeaker.core.strike_lightning',contractVersion:1}],
        protection:{externalClaimsMode:'REQUIRED'}},credentialFile:join(policy,'credential.txt')};
    writeFileSync(join(policy,'credential.txt'),randomBytes(32).toString('base64url'),{mode:0o600});
    writeFileSync(join(policy,'startup.json'),JSON.stringify(bundle,null,2)+'\n',{mode:0o600});
    writeFileSync(join(policy,'worldspeaker.properties'),`schemaVersion=1\nconfigFile=${join(policy,'startup.json')}\n`,{mode:0o600});
    writeFileSync(join(root,'personality.txt'),'Private fixture Zeus personality; not a production copy.\n',{mode:0o600});
    writeFileSync(join(root,'model.json'),JSON.stringify({primary:'openai/gpt-6-luna',histories:{discord:'separate',minecraft:'separate'}}),{mode:0o600});
  }
  const bundleFile=join(policy,'startup.json'),bundle=JSON.parse(readFileSync(bundleFile));
  const target={server:'VoiceSurvival',worldId:bundle.binding.worldId};
  let journal=new AdministrativeJournal(join(state,'journal.sqlite')),owner,engine,closed=false;
  let event=BigInt(options.eventStart??'423456789012799000'),posting=true;
  async function open(){
    owner=await createStartupPolicyOwner({target,binding:bundle.binding,bootstrapFile:join(policy,'worldspeaker.properties'),
      bundleFile,credentialFile:join(policy,'credential.txt'),stateDirectory:state,
      sentinels:[join(root,'personality.txt'),join(root,'model.json')],loadStartupConfig,enabled:options.enabled??true,
      journalState:id=>journal.get(id).state,
      assertSourceQuiescent:()=>startupPolicyOperations.forEach(operation=>journal.assertOperationLaneAvailable(operation)),
      ...(options.monotonicNow?{monotonicNow:options.monotonicNow}:{})});
    const wrapped={...owner,async prepare(...args){
      const prepared=await owner.prepare(...args);options.afterPrepare?.();
      return {...prepared,commit(...values){
        const result=prepared.commit(...values);
        if(options.killAfterEffect)process.kill(process.pid,'SIGKILL');
        if(options.loseAck)throw Error('Deliberately lost startup policy acknowledgment');
        return result;
      }};
    }};
    engine=new AdministrativeExecutor({journal,target,mutationsEnabled:true,handlers:createStartupPolicyHandlers({owner:wrapped})});
  }
  await open();
  function actor(message){return {origin:{platform:'discord',guild:'1000000000000000001',channel:'2000000000000000001',
    sender:'323456789012345678',message:message??String(++event)},assertCurrent(){},async authorize(){
      if(!posting)throw Error('Current posting permission revoked');
    }}}
  return {root,bundleFile,bootstrapFile:join(policy,'worldspeaker.properties'),actor,get owner(){return owner},
    get journal(){return journal},get engine(){return engine},revoke(){posting=false},
    async propose(operation,parameters){const authority=actor();return {record:await engine.propose({
      origin:authority.origin,slot:0,operation,parameters},authority),authority}},
    async change(operation,parameters){
      const source=actor(),proposed=await engine.propose({origin:source.origin,slot:0,operation,parameters},source);
      const confirmation=actor();await engine.confirm(proposed.id,'yes',confirmation);
      return engine.execute(proposed.id,confirmation);
    },
    async reopen(){if(!closed)journal.close();journal=new AdministrativeJournal(join(state,'journal.sqlite'));closed=false;journal.recoverInterrupted();await open()},
    load:()=>loadStartupConfig(bundleFile),close:()=>{if(!closed){journal.close();closed=true}}};
}
