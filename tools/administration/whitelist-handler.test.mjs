import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,realpath,writeFile,rm,symlink} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createWhitelistHandlers,dockerWhitelistTransport} from '../../companion/src/administration/whitelist-handler.mjs';

const target={server:'VoiceSurvival',worldId:'00000000-0000-4000-8000-000000000001'};
const profile={id:'00000000-0000-4000-8000-000000000002',name:'AdminFixture'};
const cached={uuid:profile.id,name:profile.name,expiresOn:'2099-01-01 00:00:00 +0000'};
async function fixture(t){
  const root=await realpath(await mkdtemp(join(tmpdir(),'ws-real-whitelist-handler-')));
  t.after(()=>rm(root,{recursive:true,force:true}));
  await writeFile(join(root,'usercache.json'),JSON.stringify([cached]));
  await writeFile(join(root,'whitelist.json'),'[]');
  let calls=0;
  const snapshot={target,state:{profile,listed:false,persisted:false,serverEpoch:'epoch',revision:'revision'}};
  const transport=(action,request)=>{
    calls++;
    return {version:1,nonce:request.nonce,status:action==='inspect'?'observed':'verified',
      operationId:request.operationId,snapshot:structuredClone(snapshot)};
  };
  return {root,snapshot,transport,calls:()=>calls,
    handlers:createWhitelistHandlers({target,dataDirectory:root,transport})};
}
test('known cached identities are bound to server observations without a profile network lookup',async t=>{
  const f=await fixture(t);
  const snapshot=await f.handlers['whitelist.add'].capture({player:'adminfixture'},{assertCurrent(){}});
  assert.deepEqual(snapshot.state.profile,profile);assert.equal(f.calls(),1);
  const byId=await f.handlers['whitelist.add'].capture({player:profile.id},{assertCurrent(){}});
  assert.deepEqual(byId.state.profile,profile);
});
test('unknown, expired, duplicate or symlinked cached identities cannot reach the bridge',async t=>{
  const f=await fixture(t);
  for(const entries of [[],[{...cached,expiresOn:'2000-01-01 00:00:00 +0000'}],[cached,cached]]){
    await writeFile(join(f.root,'usercache.json'),JSON.stringify(entries));
    assert.throws(()=>f.handlers['whitelist.add'].capture({player:'AdminFixture'},{assertCurrent(){}}),/unavailable/);
  }
  await rm(join(f.root,'usercache.json'));
  await writeFile(join(f.root,'other-cache.json'),JSON.stringify([cached]));
  await symlink(join(f.root,'other-cache.json'),join(f.root,'usercache.json'));
  assert.throws(()=>f.handlers['whitelist.add'].capture({player:'AdminFixture'},{assertCurrent(){}}));
  assert.equal(f.calls(),0);
});
test('model parameters cannot choose a console command, container, profile ID or filesystem path',async t=>{
  const f=await fixture(t);
  for(const parameters of [
    {player:'@a'},{player:'../../usercache.json'},
    {player:'AdminFixture',container:'PlanesAndSurvival'},
    {player:'AdminFixture',command:'op Steve'},{player:'AdminFixture',profile}
  ])assert.throws(()=>f.handlers['whitelist.add'].capture(parameters,{assertCurrent(){}}),/Invalid/);
  assert.equal(f.calls(),0);
});
test('a successful bridge receipt cannot substitute for the independent whitelist file read',async t=>{
  const f=await fixture(t);
  f.snapshot.state.listed=true;f.snapshot.state.persisted=true;
  const outcome=f.handlers['whitelist.add'].verify({player:'AdminFixture'},
    {expected:f.snapshot,receipt:{status:'verified'},assertCurrent(){}});
  assert.equal(outcome.verified,false);
  await writeFile(join(f.root,'whitelist.json'),JSON.stringify([{uuid:profile.id,name:profile.name}]));
  assert.equal(f.handlers['whitelist.add'].verify({player:'AdminFixture'},
    {expected:f.snapshot,receipt:{status:'verified'},assertCurrent(){}}).verified,true);
});
test('transport uses one fixed console capability with bounded, shell-free arguments',()=>{
  const request={version:1,nonce:'a'.repeat(32),target,profile};
  let calls=0;
  const transport=dockerWhitelistTransport('WorldspeakerWhitelistFixture-abcdefabcdef',(program,args,options)=>{
    calls++;
    assert.equal(program,'docker');
    assert.deepEqual(args.slice(0,3),['exec','WorldspeakerWhitelistFixture-abcdefabcdef','rcon-cli']);
    const [capability,action,token]=args[3].split(' ');
    assert.equal(capability,'wswhitelist');assert.equal(action,'inspect');
    assert.deepEqual(JSON.parse(Buffer.from(token,'base64url').toString()),request);
    assert.equal(options.timeout,5000);assert.equal(options.maxBuffer,16384);
    return 'WSADMIN1:'+Buffer.from(JSON.stringify({version:1,nonce:request.nonce,status:'observed'})).toString('base64url');
  });
  assert.equal(transport('inspect',request).status,'observed');
  assert.throws(()=>transport('console',request),/Unsupported/);
  assert.throws(()=>dockerWhitelistTransport('VoiceSurvival; stop'),/Invalid/);
  assert.equal(calls,1);
});
test('foreign nonces and unstructured console output cannot count as bridge responses',()=>{
  for(const output of ['Added AdminFixture to the whitelist','WSADMIN1:'+
    Buffer.from(JSON.stringify({version:1,nonce:'b'.repeat(32),status:'verified'})).toString('base64url')]){
    const transport=dockerWhitelistTransport('Fixture',()=>output);
    assert.throws(()=>transport('inspect',{version:1,nonce:'a'.repeat(32),target,profile}),/unavailable/);
  }
});
