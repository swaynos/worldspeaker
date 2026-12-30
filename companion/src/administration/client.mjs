import {request} from 'node:https';
import {constants} from 'node:fs';
import {open,lstat} from 'node:fs/promises';
import {isAbsolute,join} from 'node:path';
import {createHash} from 'node:crypto';
import {frameReader,writeFrame} from './admission-wire.mjs';
import {executionBinding} from './admission-binding.mjs';
import {conversationDigest} from './conversation-wire.mjs';

async function identityFile(directory,name){
  const file=await open(join(directory,name),constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try{
    const stat=await file.stat();
    if(!stat.isFile()||stat.uid!==process.getuid()||(stat.mode&0o077)||stat.size>16384||stat.nlink!==1)
      throw Error('Invalid administration identity');
    return await file.readFile();
  }finally{await file.close()}
}

async function administrationIdentity(config){
  const url=new URL(config.endpoint);
  if(url.protocol!=='https:'||url.username||url.password||url.pathname!=='/v1/administration'||
      url.search||url.hash||!isAbsolute(config.identity))throw Error('Invalid administration endpoint');
  const dir=await lstat(config.identity);
  if(!dir.isDirectory()||dir.isSymbolicLink()||dir.uid!==process.getuid()||(dir.mode&0o077))
    throw Error('Invalid administration identity');
  const [ca,cert,key]=await Promise.all(['ca.pem','client.pem','client.key'].map(name=>identityFile(config.identity,name)));
  return {url,ca,cert,key};
}

export async function invokeAdministration(config,{operation,callId,requester,signal,assertCurrent}){
  const {url,ca,cert,key}=await administrationIdentity(config);
  const requestId=createHash('sha256').update(JSON.stringify([requester.sessionId,requester.runId,callId])).digest('hex');
  const body=JSON.stringify({version:1,requestId,operation});
  const abort=signal?AbortSignal.any([signal,AbortSignal.timeout(10000)]):AbortSignal.timeout(10000);
  assertCurrent();
  return new Promise((resolve,reject)=>{
    const req=request(url,{method:'POST',ca,cert,key,minVersion:'TLSv1.3',agent:false,signal:abort,
      headers:{'content-type':'application/json','content-length':Buffer.byteLength(body)}},res=>{
      let text='';
      res.on('error',()=>reject(Error('Administration response unavailable')));
      res.on('data',chunk=>{
        text+=chunk;
        if(Buffer.byteLength(text)>16384)res.destroy(Error('Administration response limit'));
      });
      res.on('end',()=>{
        try{
          assertCurrent();
          if(res.statusCode!==200||res.headers['content-type']!=='application/json')throw Error('response');
          const result=JSON.parse(text);
          if(result.version!==1||result.requestId!==requestId||result.operation!==operation||
              !['verified','unavailable'].includes(result.status))throw Error('response');
          resolve(result);
        }catch{reject(Error('Administration outcome unavailable'))}
      });
    });
    req.on('error',()=>reject(Error('Administration transport unavailable')));
    // No model-controlled field can change the destination, identity or operation.
    assertCurrent();
    req.end(body);
  });
}

/** Optional v2 journal ingress; never an execution or arbitrary HTTP tool. */
export async function invokeAdministrationIngress(config,{envelope,signal,assertCurrent}){
  assertCurrent();
  const {url,ca,cert,key}=await administrationIdentity(config);
  url.pathname='/v1/administration/ingress';
  const body=JSON.stringify(envelope);
  if(Buffer.byteLength(body)>16384)throw Error('Administration ingress request limit');
  const abort=signal?AbortSignal.any([signal,AbortSignal.timeout(10000)]):AbortSignal.timeout(10000);
  assertCurrent();
  return new Promise((resolve,reject)=>{
    const req=request(url,{method:'POST',ca,cert,key,minVersion:'TLSv1.3',agent:false,signal:abort,
      headers:{'content-type':'application/json','content-length':Buffer.byteLength(body)}},res=>{
      let text='';
      res.on('error',()=>reject(Error('Administration ingress response unavailable')));
      res.on('data',chunk=>{
        text+=chunk;
        if(Buffer.byteLength(text)>16384)res.destroy(Error('Administration ingress response limit'));
      });
      res.on('end',()=>{
        try{
          assertCurrent();
          if(res.statusCode!==200||res.headers['content-type']!=='application/json')throw Error('response');
          const result=JSON.parse(text);
          if(result.version!==2||result.requestId!==envelope.requestId||result.action!==envelope.action||
              result.status!=='recorded'||result.executionEnabled!==false||!result.record)throw Error('response');
          resolve(result);
        }catch{reject(Error('Administration ingress outcome unavailable'))}
      });
    });
    req.on('error',()=>reject(Error('Administration ingress transport unavailable')));
    try{assertCurrent();req.end(body)}
    catch{req.destroy();reject(Error('Administration ingress invocation unavailable'))}
  });
}

/** One duplex request; never automatically retry an unknown execution. */
export async function invokeExecutionAdmission(config,{approver,signal}){
  approver.assertCurrent();
  const {url,ca,cert,key}=await administrationIdentity(config);
  url.pathname='/v1/administration/execution';
  const abort=AbortSignal.any([AbortSignal.timeout(10000),...signal?[signal]:[],...approver.signal?[approver.signal]:[]]);
  approver.assertCurrent();
  return new Promise((resolve,reject)=>{
    const req=request(url,{method:'POST',ca,cert,key,minVersion:'TLSv1.3',agent:false,signal:abort,
      headers:{'content-type':'application/x-ndjson'}},async res=>{
      const reader=frameReader(res);
      try{
        if(res.statusCode!==200||res.headers['content-type']!=='application/x-ndjson')throw Error('response');
        for(let count=0;count<16;count++){
          const frame=await reader.read(abort);approver.assertCurrent();
          if(frame.type==='authorize'){
            const grant=await approver.grant(frame,abort);
            approver.assertCurrent();writeFrame(req,grant);
          }else if(frame.type==='result'){
            if(frame.operationId!==approver.start.operationId||frame.digest!==approver.start.digest||
                frame.record?.id!==approver.start.operationId||executionBinding(frame.record)!==approver.start.digest||
                !['verified','failed','unknown','cancelled'].includes(frame.record.state))throw Error('response');
            req.end();resolve(frame.record);return;
          }else throw Error('frame');
        }
        throw Error('limit');
      }catch{
        req.destroy();reject(Error('Execution outcome unavailable; reconcile without replay'));
      }finally{reader.close()}
    });
    req.on('error',()=>reject(Error('Execution outcome unavailable; reconcile without replay')));
    try{approver.assertCurrent();writeFrame(req,approver.start)}
    catch{req.destroy();reject(Error('Execution invocation unavailable'))}
  });
}

/** One pinned-mTLS conversational exchange. Never retry an uncertain handoff. */
export async function invokeConversationAdmission(config,{approver,signal}){
  approver.assertCurrent();
  const {url,ca,cert,key}=await administrationIdentity(config);
  url.pathname='/v1/administration/conversation';
  const digest=conversationDigest(approver.start);
  const abort=AbortSignal.any([AbortSignal.timeout(10000),...(signal?[signal]:[]),...(approver.signal?[approver.signal]:[])]);
  approver.assertCurrent();
  return new Promise((resolve,reject)=>{
    const req=request(url,{method:'POST',ca,cert,key,minVersion:'TLSv1.3',agent:false,signal:abort,
      headers:{'content-type':'application/x-ndjson'}},async res=>{
      const reader=frameReader(res,{maxBytes:65536,maxFrames:12});
      try{
        if(res.statusCode!==200||res.headers['content-type']!=='application/x-ndjson')throw Error('response');
        for(let count=0;count<12;count++){
          const frame=await reader.read(abort);approver.assertCurrent();
          if(frame.type==='conversation_authorize'){
            const grant=await approver.grant(frame,abort);
            approver.assertCurrent();writeFrame(req,grant);
          }else if(frame.type==='conversation_result'){
            if(frame.requestId!==approver.start.requestId||frame.digest!==digest||
                !['recorded','unknown','rejected','unavailable'].includes(frame.result?.status)||
                frame.result.executionEnabled!==false)throw Error('response');
            req.end();resolve(frame.result);return;
          }else throw Error('frame');
        }
        throw Error('limit');
      }catch{
        req.destroy();reject(Error('Conversation outcome unavailable; reconcile without replay'));
      }finally{reader.close()}
    });
    req.on('error',()=>reject(Error('Conversation outcome unavailable; reconcile without replay')));
    try{approver.assertCurrent();writeFrame(req,approver.start)}
    catch{req.destroy();reject(Error('Conversation invocation unavailable'))}
  });
}

/** server-host -> gateway-host, dedicated pinned client role; fresh permission only. */
export async function invokeMaintenancePermission(config,{delegation,digest,nonce,signal}){
  const {url,ca,cert,key}=await administrationIdentity(config);
  url.pathname='/v1/administration/maintenance-permission';
  const body=JSON.stringify({version:1,delegation,digest,nonce});
  if(Buffer.byteLength(body)>12000)throw Error('Maintenance permission request limit');
  const abort=AbortSignal.any([AbortSignal.timeout(1000),...(signal?[signal]:[])]);
  return new Promise((resolve,reject)=>{
    const req=request(url,{method:'POST',ca,cert,key,minVersion:'TLSv1.3',agent:false,signal:abort,
      headers:{'content-type':'application/json','content-length':Buffer.byteLength(body)}},res=>{
      let text='';
      res.on('error',()=>reject(Error('Maintenance permission response unavailable')));
      res.on('data',chunk=>{text+=chunk;if(Buffer.byteLength(text)>2048)res.destroy(Error('Permission response limit'))});
      res.on('end',()=>{
        try{
          const result=JSON.parse(text);
          if(res.statusCode!==200||res.headers['content-type']!=='application/json'||result.version!==1||
              typeof result.allowed!=='boolean'||result.digest!==digest||result.nonce!==nonce)throw Error('response');
          resolve(result);
        }catch{reject(Error('Maintenance permission unavailable'))}
      });
    });
    req.on('error',()=>reject(Error('Maintenance permission transport unavailable')));
    req.end(body);
  });
}
