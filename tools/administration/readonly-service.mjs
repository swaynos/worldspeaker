import {createServer} from 'node:https';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {readFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';

const exec=promisify(execFile);
const target='VoiceSurvival';
const operations=new Set(['server.status','players.list']);

export async function readMinecraft(operation,execute=exec){
  const options={timeout:5000,maxBuffer:65536,encoding:'utf8'};
  if(operation==='server.status'){
    const {stdout}=await execute('docker',['inspect','--format',
      '{"running":{{.State.Running}},"health":{{json .State.Health.Status}},"startedAt":{{json .State.StartedAt}}}',target],options);
    const state=JSON.parse(stdout);
    if(typeof state.running!=='boolean'||!['healthy','unhealthy','starting'].includes(state.health)||
        typeof state.startedAt!=='string')throw Error('Invalid service observation');
    return {server:target,...state,scope:'container_only'};
  }
  if(operation==='players.list'){
    const {stdout}=await execute('docker',['exec',target,'rcon-cli','list'],options);
    const clean=stdout.replace(/\x1b\[[0-9;]*m/g,'').trim();
    const match=/^There are (\d+) of a max of (\d+) players online:\s*(.*)$/.exec(clean);
    if(!match)throw Error('Invalid player observation');
    const players=match[3]?match[3].split(/,\s*/):[];
    if(players.length!==Number(match[1])||!players.every(name=>/^[A-Za-z0-9_]{1,16}$/.test(name)))
      throw Error('Invalid player observation');
    return {server:target,online:players.length,maximum:Number(match[2]),players,scope:'live_minecraft'};
  }
  throw Error('Unsupported operation');
}

export function administrationServer({ca,cert,key,clientFingerprint},read=readMinecraft,{ingress,execution,conversation,maintenancePermission}={}){
  let active=0;
  return createServer({ca,cert,key,requestCert:true,rejectUnauthorized:true,minVersion:'TLSv1.3',
    requestTimeout:10000,headersTimeout:10000,maxHeaderSize:8192},async(req,res)=>{
    res.setHeader('content-type','application/json');
    if(!req.socket.authorized||!clientFingerprint||req.socket.getPeerCertificate().fingerprint256!==clientFingerprint){
      res.writeHead(403).end('{"error":"denied"}');return;
    }
    const ingressRequest=typeof ingress==='function'&&req.url==='/v1/administration/ingress';
    const executionRequest=typeof execution==='function'&&req.url==='/v1/administration/execution';
    const conversationRequest=typeof conversation==='function'&&req.url==='/v1/administration/conversation';
    const permissionRequest=typeof maintenancePermission==='function'&&req.url==='/v1/administration/maintenance-permission';
    const duplexRequest=executionRequest||conversationRequest;
    if(req.method!=='POST'||(!ingressRequest&&!duplexRequest&&!permissionRequest&&req.url!=='/v1/administration')||
        req.headers['content-type']!==(duplexRequest?'application/x-ndjson':'application/json')){
      res.writeHead(400).end('{"error":"invalid request"}');return;
    }
    if(active>=2){res.writeHead(503).end('{"error":"busy"}');return}
    active++;
    try{
      if(duplexRequest){
        const controller=new AbortController();
        const disconnected=()=>{if(!res.writableFinished)controller.abort()};
        const ignoreError=()=>{};
        req.once('aborted',disconnected);res.once('close',disconnected);req.on('error',ignoreError);
        const signal=AbortSignal.any([controller.signal,AbortSignal.timeout(10000)]);
        const assertCurrent=()=>{
          if(signal.aborted||req.aborted||res.destroyed||!req.socket.authorized)throw Error('Execution connection unavailable');
        };
        try{await (conversationRequest?conversation:execution)(req,res,{signal,assertCurrent})}
        finally{req.off('aborted',disconnected);res.off('close',disconnected)}
        return;
      }
      let body='';
      for await(const chunk of req){
        body+=chunk;
        if(Buffer.byteLength(body)>(ingressRequest||permissionRequest?16384:1024))throw Error('limit');
      }
      const request=JSON.parse(body);
      if(ingressRequest||permissionRequest){
        const controller=new AbortController();
        const disconnected=()=>{if(!res.writableFinished)controller.abort()};
        req.once('aborted',disconnected);res.once('close',disconnected);
        const signal=AbortSignal.any([controller.signal,AbortSignal.timeout(10000)]);
        const assertCurrent=()=>{
          if(signal.aborted||req.aborted||res.destroyed||!req.socket.authorized)
            throw Error('Administrative connection unavailable');
        };
        try{
          assertCurrent();
          const result=await (permissionRequest?maintenancePermission:ingress)(request,{assertCurrent,signal});
          assertCurrent();res.end(JSON.stringify(result));
        }finally{req.off('aborted',disconnected);res.off('close',disconnected)}
        return;
      }
      if(!request||Object.keys(request).sort().join(',')!=='operation,requestId,version'||
          request.version!==1||!/^[a-f0-9]{64}$/.test(request.requestId)||!operations.has(request.operation))
        throw Error('Invalid request');
      const base={version:1,requestId:request.requestId,operation:request.operation};
      try{
        const observation=await read(request.operation);
        res.end(JSON.stringify({...base,status:'verified',observedAt:new Date().toISOString(),observation}));
      }catch{
        res.end(JSON.stringify({...base,status:'unavailable',reason:'Current server observation unavailable'}));
      }
    }catch{
      if(!res.destroyed){
        if(res.headersSent)res.destroy();
        else res.writeHead(400).end('{"error":"invalid request"}');
      }
    }finally{active--}
  });
}

// Bundled isolated harnesses explicitly remove the executable entrypoint.
if(typeof WS_ADMIN_SERVICE_LIBRARY==='undefined'&&process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  const path=process.argv[2];
  if(!path)throw Error('Private configuration path required');
  const config=JSON.parse(await readFile(path,'utf8'));
  const [ca,cert,key]=await Promise.all(['ca','cert','key'].map(k=>readFile(config[k])));
  administrationServer({ca,cert,key,clientFingerprint:config.clientFingerprint}).listen(config.port,config.host);
}
