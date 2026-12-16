import {lstat,readFile,realpath} from 'node:fs/promises';
import {join} from 'node:path';
import {adminServer} from '../src/admin.mjs';
import {workspaceStatus} from '../src/operator.mjs';

process.umask(0o077);
const identity='/identity', root='/workspace';
async function check(path,directory=false){
  const st=await lstat(path);
  if(await realpath(path)!==path || st.uid!==process.getuid() || (st.mode&0o777)!==(directory?0o700:0o600) ||
     (directory?!st.isDirectory():!st.isFile()||st.nlink!==1||!st.size||st.size>16384))throw Error('private input');
}
async function read(name){const file=join(identity,name);await check(file);return readFile(file);}
async function start(){
  if(process.versions.node!=='24.22.1'||process.getuid()===0)throw Error('runtime');
  await check(identity,true);await check(root,true);
  const [ca,cert,key,pin]=await Promise.all(['ca.pem','server.pem','server.key','client.sha256'].map(read));
  const clientFingerprint=pin.toString().trim();
  if(!/^(?:[A-F0-9]{2}:){31}[A-F0-9]{2}$/.test(clientFingerprint))throw Error('pin');
  // Permit first build on a valid workspace. Drafts never authorize assessments.
  await workspaceStatus(root);
  const server=adminServer(root,{ca,cert,key,clientFingerprint});
  server.on('error',()=>{console.error('admin listener unavailable');process.exit(1);});
  server.listen(9443,'0.0.0.0',()=>console.log('admin ready'));
  const stop=()=>server.close();
  process.once('SIGTERM',stop);process.once('SIGINT',stop);
}
start().catch(()=>{console.error('admin startup refused');process.exitCode=1;});
