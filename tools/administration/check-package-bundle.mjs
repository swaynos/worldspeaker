import {readFileSync,appendFileSync} from 'node:fs';
import {join} from 'node:path';
import {isBuiltin} from 'node:module';
import {pathToFileURL} from 'node:url';

const dependencies=Object.freeze({
  ajv:'8.17.1','fast-deep-equal':'3.1.3','fast-uri':'3.1.9','json-schema-traverse':'1.0.0'
});
export function checkPackageBundle(metadata){
  const external=Object.values(metadata.outputs).flatMap(output=>output.imports.filter(row=>row.external));
  if(external.some(row=>!isBuiltin(row.path)&&row.path!=='openclaw/plugin-sdk/plugin-entry'))
    throw Error('Undeclared external runtime dependency in read-only package');
  const forbidden=/\/administration\/(?:execution|maintenance-(?:worker|service|jobs)|mutation-ingress|whitelist-handler|economy-policy-handler|startup-policy-(?:owner|handler))\.mjs$/;
  if(Object.keys(metadata.inputs).some(name=>forbidden.test(name)||/\/economy\/src\/(?:typed-policy|config-writer)\.mjs$/.test(name)))
    throw Error('Mutation runtime included in read-only package');
  const roots=[...new Set(Object.keys(metadata.inputs).filter(name=>name.includes('/node_modules/'))
    .map(name=>name.slice(0,name.indexOf('/node_modules/')+14)+name.split('/node_modules/')[1].split('/')[0]))].sort();
  if(roots.length!==Object.keys(dependencies).length)throw Error('Unexpected bundled dependencies');
  return roots.map(root=>{
    const info=JSON.parse(readFileSync(join(root,'package.json'),'utf8'));
    if(dependencies[info.name]!==info.version)throw Error('Unqualified bundled dependency version');
    const license=readFileSync(join(root,'LICENSE'),'utf8');
    if(license.includes('*/'))throw Error('License requires separate notice packaging');
    return `${info.name} ${info.version}\n${license}`;
  });
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  const notices=checkPackageBundle(JSON.parse(readFileSync(process.argv[2],'utf8')));
  appendFileSync(process.argv[3],`\n/*\nBundled third-party license notices\n\n${notices.join('\n\n')}\n*/\n`);
}
