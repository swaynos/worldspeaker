import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {checkPackageBundle} from './check-package-bundle.mjs';

test('package policy rejects hidden external dependencies and mutation runtimes',()=>{
  const metadata={outputs:{bundle:{imports:[{external:true,path:'ajv'}]}},inputs:{}};
  assert.throws(()=>checkPackageBundle(metadata),/external runtime dependency/);
  metadata.outputs.bundle.imports=[];
  metadata.inputs['companion/src/administration/execution.mjs']={};
  assert.throws(()=>checkPackageBundle(metadata),/Mutation runtime/);
});
test('read-only package bundles pinned dependencies with notices and only host SDK external',{timeout:30000},()=>{
  const root=mkdtempSync(join(tmpdir(),'administration-package-'));
  try{
    execFileSync('sh',['tools/administration/build.sh',root],{stdio:'pipe',timeout:20000});
    const archive=join(root,'worldspeaker-administration-0.1.0-dev.1.tgz');
    const bundled=execFileSync('tar',['-xOf',archive,'package/dist/plugin.mjs'],{encoding:'utf8',maxBuffer:2*1024*1024});
    assert.match(bundled,/Bundled third-party license notices/);
    assert.match(bundled,/ajv 8\.17\.1/);
    assert.doesNotMatch(bundled,/from ["']ajv["']/);
    const manifest=JSON.parse(execFileSync('tar',['-xOf',archive,'package/openclaw.plugin.json'],{encoding:'utf8'}));
    assert.deepEqual(manifest.contracts.tools,['worldspeaker_admin_status','worldspeaker_admin_players']);
    assert.match(readFileSync('tools/administration/build.sh','utf8'),/check-package-bundle/);
  }finally{rmSync(root,{recursive:true,force:true})}
});
