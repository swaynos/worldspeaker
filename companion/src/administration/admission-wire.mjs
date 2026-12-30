import {StringDecoder} from 'node:string_decoder';
/** Bounded NDJSON framing for one authenticated duplex execution request. */
export function frameReader(stream,{maxBytes=65536,maxFrames=32}={}){
  let bytes=0,frames=0,pending='',ended=false,error,waiter;
  const queue=[];
  const decoder=new StringDecoder('utf8');
  function fail(){error=new Error('Administrative admission channel unavailable');notify()}
  function notify(){if(waiter){const wake=waiter;waiter=undefined;wake()}}
  const data=chunk=>{
    bytes+=chunk.length;
    if(bytes>maxBytes){fail();stream.destroy();return}
    pending+=decoder.write(chunk);
    let index;
    while((index=pending.indexOf('\n'))>=0){
      const line=pending.slice(0,index);pending=pending.slice(index+1);
      if(++frames>maxFrames||!line||Buffer.byteLength(line)>16384){fail();stream.destroy();return}
      try{queue.push(JSON.parse(line))}catch{fail();stream.destroy();return}
    }
    notify();
  };
  const end=()=>{ended=true;notify()};
  stream.on('data',data);stream.on('end',end);stream.on('error',fail);stream.on('aborted',fail);stream.on('close',end);
  return {
    async read(signal){
      for(;;){
        if(signal?.aborted||error)throw error??new Error('Administrative admission cancelled');
        if(queue.length)return queue.shift();
        if(ended)throw Error('Administrative admission channel ended');
        await new Promise(resolve=>{
          const wake=()=>{signal?.removeEventListener('abort',wake);resolve()};
          waiter=wake;signal?.addEventListener('abort',wake,{once:true});
          if(signal?.aborted)wake();
        });
      }
    },
    close(){
      stream.off('data',data);stream.off('end',end);stream.off('error',fail);stream.off('aborted',fail);stream.off('close',end);
    }
  };
}
export function writeFrame(stream,frame){
  const text=JSON.stringify(frame)+'\n';
  if(Buffer.byteLength(text)>16384||stream.destroyed||stream.writableEnded)throw Error('Administrative admission channel unavailable');
  stream.write(text);
}
