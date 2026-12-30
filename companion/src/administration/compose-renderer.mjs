import {execFileSync} from 'node:child_process';
import {mkdtempSync,writeFileSync,rmSync,lstatSync,realpathSync} from 'node:fs';
import {join,isAbsolute} from 'node:path';
import {createHash} from 'node:crypto';
import {configurationValues} from './configuration-handler.mjs';

function canonical(v){
  if(Array.isArray(v))return v.map(canonical);
  if(v&&typeof v==='object')return Object.fromEntries(Object.keys(v).sort().map(k=>[k,canonical(v[k])]));
  return v;
}
/** Only `compose config`: no lifecycle command or model-supplied executable. */
export function createComposeRenderer({baseFile,envFile,stateDirectory,projectName},execute=execFileSync){
  if(!isAbsolute(baseFile)||envFile!==undefined&&!isAbsolute(envFile)||
      !/^[a-z0-9][a-z0-9_-]{0,95}$/.test(projectName))throw Error('Invalid Compose source binding');
  const stat=lstatSync(stateDirectory);
  if(!stat.isDirectory()||stat.isSymbolicLink()||realpathSync(stateDirectory)!==stateDirectory||
      stat.uid!==process.getuid()||(stat.mode&0o077))throw Error('Unsafe Compose staging directory');
  return document=>{
    const directory=mkdtempSync(join(stateDirectory,'render-')),candidate=join(directory,'overlay.json');
    try{
      writeFileSync(candidate,JSON.stringify(document),{mode:0o600,flag:'wx'});
      const output=execute('docker',['compose',...envFile?['--env-file',envFile]:[],
        '--project-name',projectName,'-f',baseFile,'-f',candidate,'config','--format','json'],
        {encoding:'utf8',timeout:5000,maxBuffer:1024*1024,stdio:['ignore','pipe','pipe']});
      const effective=JSON.parse(output);
      // `compose config` retains "$$" for round-tripping; the container receives
      // one literal dollar. Observe the engine value, not the escaped source.
      const environment=Object.fromEntries(Object.entries(effective.services?.minecraft?.environment??{})
        .map(([k,v])=>[k,typeof v==='string'?v.replaceAll('$$','$'):v]));
      return {values:configurationValues(environment),
        fingerprint:createHash('sha256').update(JSON.stringify(canonical(effective))).digest('hex')};
    }catch{throw Error('Effective Compose configuration unavailable')}
    finally{rmSync(directory,{recursive:true,force:true})}
  };
}
