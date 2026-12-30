// One generated, network-isolated container owns both real runtime processes.
import {spawn} from 'node:child_process';
import {openSync} from 'node:fs';
import {createConnection} from 'node:net';
import {setTimeout} from 'node:timers/promises';
if(process.env.WS_COHERENT_FIXTURE!=='1')throw Error('Private coherent fixture required');
process.umask(0o077);
const output=name=>openSync('/app/'+name,'a',0o600);
const gateway=spawn(process.execPath,['/app/node_modules/openclaw/openclaw.mjs','gateway','run'],{
  env:{...process.env,HOME:'/app/home',OPENCLAW_STATE_DIR:'/app/state',
    OPENCLAW_CONFIG_PATH:'/app/config/openclaw.json',OPENCLAW_GATEWAY_PORT:'18790',OPENCLAW_NO_RESPAWN:'1'},
  stdio:['ignore',output('gateway-stdout.log'),output('gateway-stderr.log')]});
let java;
let stopping=false;
async function stop(code){
  if(stopping)return;stopping=true;
  const end=child=>new Promise(resolve=>{
    if(!child||child.exitCode!==null||child.signalCode!==null)return resolve();
    child.once('exit',resolve);child.kill('SIGTERM');
  });
  await end(java);await end(gateway);process.exit(code);
}
process.on('SIGTERM',()=>void stop(0));process.on('SIGINT',()=>void stop(0));
gateway.on('exit',()=>{if(!stopping)void stop(1)});
try{
  const deadline=performance.now()+90000;
  let listening=false;
  while(!stopping&&performance.now()<deadline){
    listening=await new Promise(resolve=>{
      const socket=createConnection({host:'127.0.0.1',port:39881});
      socket.once('connect',()=>{socket.destroy();resolve(true)});
      socket.once('error',()=>resolve(false));socket.setTimeout(500,()=>{socket.destroy();resolve(false)});
    });
    if(listening)break;
    await setTimeout(250);
  }
  if(!listening||stopping)throw Error('Private native listener readiness expired');
  java=spawn('/opt/ws-java/bin/java',['-Xmx1G','-Djava.io.tmpdir=/data/temp',
    '-Dworldspeaker.fixture.coherent=true','-Dworldspeaker.administration.enabled=false',
    '-jar',process.env.WS_FIXTURE_LAUNCHER,'nogui'],{cwd:'/data',
    stdio:['ignore',output('minecraft-stdout.log'),output('minecraft-stderr.log')]});
  java.on('exit',()=>{if(!stopping)void stop(1)});
}catch{await stop(1)}
