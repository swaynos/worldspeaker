import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { assessRepository, validateRepositoryRequest, verifyRepository, runRepositoryAssessment } from '../src/repository-assessment.mjs';
import { validatePlayerRequest } from '../src/player-assessment.mjs';
const id = '00000000-0000-4000-8000-000000000001';
const stack = { id: 'minecraft:diamond', count: '1' };
const request = (stacks = [stack]) => ({ schemaVersion: 2, playerId: id, side: 'offering', selectionId: id, revision: '1', stacks });
const value = (outcome = 'valued') => ({ catalogueHash: 'a'.repeat(64), policyHash: 'b'.repeat(64), offering: { outcome, stacks: [] } });
const assess = async () => value();
test('legacy held offering schema is refused while reward shape is unchanged', () => {
  assert.throws(() => validatePlayerRequest({schemaVersion:1,playerId:id,side:'offering',stack}));
  assert.doesNotThrow(() => validatePlayerRequest({schemaVersion:1,playerId:id,side:'reward',stack}));
});
test('repository passes all root stacks using active-only server catalogue and mutates no request', async () => {
  const input=request([stack,{id:'minecraft:dirt',count:'64'}]); const before=structuredClone(input); let calls=0;
  const result=await assessRepository('/private/server',input,async (root, data, options) => {
    assert.equal(root,'/private/server');assert.deepEqual(options,{requireActive:true});assert.deepEqual(data.reward,[]);
    assert.deepEqual(data.offering,calls++===0?input.stacks:[]);return value();
  });
  assert.equal(result.status,'VALUED');assert.match(result.context,/^[a-f0-9]{64}$/u);assert.deepEqual(input,before);assert.equal(calls,2);
});
for(const field of ['root','hash','mode','contents','coordinates','owner','permission','requireActive']) test(`repository rejects untrusted ${field}`,()=>{
  assert.throws(()=>validateRepositoryRequest({...request(),[field]:'PRIVATE_CANARY'}));
});
test('repository rejects malformed counts, oversized root/node lists, invalid revision, and wrong side',()=>{
  for(const count of ['0','-1','1/2','1000000',1])assert.throws(()=>validateRepositoryRequest(request([{...stack,count}])));
  assert.throws(()=>validateRepositoryRequest(request(Array(55).fill(stack))));
  assert.throws(()=>validateRepositoryRequest({...request(),revision:'9223372036854775808'}));
  assert.throws(()=>validateRepositoryRequest({...request(),side:'reward'}));
  const nested={id:'minecraft:shulker_box',count:'1',components:{unsupported:true},contents:Array(64).fill(stack)};
  assert.throws(()=>validateRepositoryRequest(request([nested,nested])));
});
for(const name of ['command_block','chain_command_block','repeating_command_block','command_block_minecart']) test(`repository prohibits nested ${name} even with permissive valuation`,async()=>{
  const forbidden={id:`minecraft:${name}`,count:'1',components:{unsupported:true}};
  const result=await assessRepository('',request([{id:'minecraft:shulker_box',count:'1',components:{unsupported:true},contents:[forbidden]}]),assess);
  assert.equal(result.status,'PROHIBITED');
});
test('empty repository is unresolved, never a free approved offering',async()=>{
  assert.equal((await assessRepository('',request([]),assess)).status,'UNRESOLVED');
});
test('unknown content anywhere makes whole repository unresolved',async()=>{
  assert.equal((await assessRepository('',request([stack,{id:'minecraft:unknown',count:'1'}]),async()=>value('unresolved'))).status,'UNRESOLVED');
});
test('catalogue or policy changes during assessment produce no approval',async()=>{
  for(const field of ['catalogueHash','policyHash']) {
    let calls=0;const result=await assessRepository('',request(),async()=>({...value(),...(calls++?{[field]:'c'.repeat(64)}:{})}));
    assert.deepEqual(result,{status:'STALE',context:''});
  }
});
test('final publication check binds exact catalogue and policy identity',async()=>{
  const receipt=await assessRepository('',request(),assess);
  assert.equal((await verifyRepository('',{schemaVersion:2,context:receipt.context},assess)).status,'VALUED');
  assert.equal((await verifyRepository('',{schemaVersion:2,context:receipt.context},async()=>({...value(),policyHash:'c'.repeat(64)}))).status,'STALE');
});
test('stream errors, private failures, and oversized input disclose only unavailable',async()=>{
  for(const body of ['{','x'.repeat(32769),JSON.stringify({...request(),root:'/private/SECRET'}),JSON.stringify(request())]) {
    let out='';await runRepositoryAssessment('/private/SECRET',false,Readable.from([body]),{write:v=>out+=v},async()=>{throw Error('PRIVATE_CANARY');});
    assert.equal(out,'{"status":"UNAVAILABLE","context":""}\n');
  }
});
test('verification cannot smuggle extra authority fields',async()=>{
  await assert.rejects(verifyRepository('',{schemaVersion:2,context:'a'.repeat(64),root:'/private'},assess));
});
