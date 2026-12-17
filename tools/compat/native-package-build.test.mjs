import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import test from 'node:test';

const root=fileURLToPath(new URL('../..',import.meta.url));
const manifestBytes=readFileSync(resolve(root,'compatibility/deployment.json'));
const deployment=JSON.parse(manifestBytes);
const digest=createHash('sha256').update(manifestBytes).digest('hex');
const nativePackage=JSON.parse(readFileSync(resolve(root,'companion/native/package.json')));
const archive=resolve(root,'companion/native',nativePackage.name.replace(/^@/u,'').replace('/','-')+'-'+nativePackage.version+'.tgz');
function run(command,args,env=process.env){
 const result=spawnSync(command,args,{cwd:root,env,encoding:'utf8',timeout:60000,maxBuffer:4*1024*1024});
 assert.ifError(result.error);assert.equal(result.status,0,result.stdout+'\n'+result.stderr);return result.stdout;
}
function read(name){return run('tar',['-xOzf',archive,'package/'+name]);}
test('public native builds cannot retain a development override, even from the caller environment',()=>{
 for(const inherited of [undefined,'false']){
  const env={...process.env};
  if(inherited===undefined)delete env.WORLDSPEAKER_CANDIDATE_BUILD;else env.WORLDSPEAKER_CANDIDATE_BUILD=inherited;
  run('sh',['companion/native/build.sh'],env);
  const bundle=read('dist/native.mjs');const match=/var DEPLOYMENT = (\{[\s\S]*?\n\});/u.exec(bundle);
  assert.ok(match,'native archive must carry explicit generated deployment facts');
  const facts=JSON.parse(match[1]);
  assert.equal(facts.localDevelopmentAllowed,false,'public native packages must refuse local-development overrides');
  assert.equal(facts.manifestRevision,deployment.manifestRevision);assert.equal(facts.manifestSha256,digest);
  assert.equal(facts.deploymentId,deployment.deploymentId);assert.equal(facts.protocol,deployment.companion.protocol);
  const plugin=JSON.parse(read('openclaw.plugin.json'));
  assert.ok(plugin.contracts.tools.includes('worldspeaker_offering'));
  assert.equal(new Set(plugin.contracts.tools).size,plugin.contracts.tools.length);
  assert.match(bundle,/validateOfferingObservation/u);
 }
});
