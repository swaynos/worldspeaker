import {constants,openSync,closeSync,fstatSync,lstatSync,realpathSync,readFileSync,
  writeFileSync,fsyncSync,mkdirSync,readdirSync,renameSync,unlinkSync} from 'node:fs';
import {join,dirname,relative,resolve} from 'node:path';
import {createHash,randomBytes} from 'node:crypto';
import {prepareRuntimeRoot,loadOperatorConfig,readSnapshot,validateEconomyDocument} from './config.mjs';
import {configurationWriter} from './config-writer.mjs';

const hash=value=>createHash('sha256').update(value).digest('hex');
const canonical=value=>value&&typeof value==='object'?
  Array.isArray(value)?'['+value.map(canonical).join(',')+']':
    '{'+Object.keys(value).sort().map(key=>JSON.stringify(key)+':'+canonical(value[key])).join(',')+'}':
  JSON.stringify(value);
const digest=value=>hash(canonical(value));
const identity=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
const sides=['accept_as_offering','grant_as_reward'];
export function prohibitionArguments(value){
  if(!value||Object.getPrototypeOf(value)!==Object.prototype||
      Reflect.ownKeys(value).sort().join(',')!=='direction,item,prohibited'||
      Object.values(Object.getOwnPropertyDescriptors(value)).some(row=>!row.enumerable||!Object.hasOwn(row,'value'))||
      typeof value.item!=='string'||value.item.length>96||!/^[a-z0-9_.-]+:[a-z0-9_./-]+$/.test(value.item)||
      !['offering','reward','both'].includes(value.direction)||typeof value.prohibited!=='boolean')
    throw Error('Invalid typed prohibition');
  return {item:value.item,direction:value.direction,prohibited:value.prohibited};
}
function directory(path,privateOnly=false){
  const value=lstatSync(path);
  if(!value.isDirectory()||value.isSymbolicLink()||realpathSync(path)!==path||
      value.uid!==process.getuid()||(value.mode&(privateOnly?0o077:0o022)))throw Error('Unsafe policy directory');
}
function read(root,file,max=1048576){
  if(file!==resolve(file)||!file.startsWith(root+'/'))throw Error('Policy path escaped owner');
  for(let parent=dirname(file);parent!==root;parent=dirname(parent))directory(parent);
  directory(root,true);
  const fd=openSync(file,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try{
    const before=fstatSync(fd,{bigint:true});
    if(!before.isFile()||before.uid!==BigInt(process.getuid())||before.nlink!==1n||
        before.size>BigInt(max)||(before.mode&0o022n))throw Error('Unsafe policy input');
    const bytes=readFileSync(fd),after=fstatSync(fd,{bigint:true}),path=lstatSync(file,{bigint:true});
    if(before.ino!==path.ino||path.isSymbolicLink()||before.size!==BigInt(bytes.length)||
        before.ctimeNs!==after.ctimeNs||before.mtimeNs!==after.mtimeNs||before.size!==after.size)
      throw Error('Policy input changed while reading');
    return {bytes,token:{path:relative(root,file),sha256:hash(bytes),device:String(before.dev),
      inode:String(before.ino),ctimeNs:String(before.ctimeNs),mtimeNs:String(before.mtimeNs)}};
  }finally{closeSync(fd)}
}
function sync(path){const fd=openSync(path,constants.O_RDONLY);try{fsyncSync(fd)}finally{closeSync(fd)}}
function create(path,bytes){
  const fd=openSync(path,constants.O_CREAT|constants.O_EXCL|constants.O_WRONLY|constants.O_NOFOLLOW,0o600);
  try{writeFileSync(fd,bytes);fsyncSync(fd)}finally{closeSync(fd)}
}

/** Default-off operator-file owner only. Never publishes a catalogue or enables trading. */
export async function createTypedPolicyOwner({root,target,enabled=false,now=Date.now,
  monotonicNow=()=>performance.now(),journalState,assertSourceQuiescent}){
  if(target?.server!=='VoiceSurvival'||!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(target.worldId??''))
    throw Error('Invalid economy policy target');
  const roots=await prepareRuntimeRoot(root);
  if(enabled===true&&(typeof journalState!=='function'||typeof assertSourceQuiescent!=='function'))
    throw Error('Bound source journal required for policy effects');
  directory(roots.root,true);directory(roots.state,true);
  const ledger=join(roots.state,'administration-policy');
  try{mkdirSync(ledger,{mode:0o700})}catch(error){if(error.code!=='EEXIST')throw error}
  directory(ledger,true);
  const bound=Object.freeze({server:target.server,worldId:target.worldId});
  const rowId=item=>'administration-'+hash(item);
  function admitted(){if(enabled!==true)throw Error('Typed economy policy mutations disabled')}
  function records(){
    const names=readdirSync(ledger);
    if(names.length>2048)throw Error('Policy ledger capacity exceeded');
    return names.map(name=>{
      if(!/^[a-f0-9]{64}\.json$/.test(name))throw Error('Unreconciled policy staging or ledger entry');
      const value=JSON.parse(read(roots.root,join(ledger,name),8192).bytes);
      if(value.operationId!==name.slice(0,-5)||!['executing','verified'].includes(value.state)||
          !identity(value.argumentsDigest)||canonical(value.target)!==canonical(bound))throw Error('Invalid policy ledger');
      return value;
    });
  }
  function captureFiles(files){
    if(files.length>64||new Set(files).size!==files.length)throw Error('Policy scope capacity');
    return files.map(file=>read(roots.root,join(roots.root,file),file==='snapshot.json'?16777216:1048576).token);
  }
  async function view(parameters){
    const args=prohibitionArguments(parameters),first=await loadOperatorConfig(roots);
    const paths=[...first.sourceFiles,'snapshot.json'].sort(),before=captureFiles(paths);
    const config=await loadOperatorConfig(roots),snapshot=await readSnapshot(roots);
    const afterPaths=[...config.sourceFiles,'snapshot.json'].sort(),after=captureFiles(afterPaths);
    if(canonical(paths)!==canonical(afterPaths)||digest(before)!==digest(after))
      throw Error('Economic inputs changed during validated capture');
    if(snapshot.items.filter(row=>row.id===args.item).length!==1)throw Error('Current unique registry item required');
    const id=rowId(args.item),rows=config.exchangePolicy.prohibitions.filter(row=>row.id===id);
    if(rows.length>1||rows.some(row=>canonical(row.targets)!==canonical({items:[args.item]})))
      throw Error('Administrative policy namespace collision');
    const deny=rows[0]?.deny??[];
    return {config,paths,tokens:after,policy:config.exchangePolicy,
      snapshot:{target:bound,state:{scope:'operator_exchange_policy_file',inputsDigest:digest(after),
        policyDigest:digest(config.exchangePolicy),ownedRule:{id,deny:[...deny]},
        minecraftAdoption:'unconfirmed',tradingModeChanged:false}}};
  }
  async function inspect(parameters){
    const lock=configurationWriter(roots);
    try{return (await view(parameters)).snapshot}finally{lock.release()}
  }
  async function prepare(parameters){
    admitted();
    const args=prohibitionArguments(parameters),argumentsDigest=digest(args),lock=configurationWriter(roots);
    let temporary;
    try{
      assertSourceQuiescent();
      if(records().some(row=>row.state==='executing'||journalState(row.operationId)!=='verified'))
        throw Error('Unsettled source or owner effect blocks this policy lane');
      const current=await view(args),id=rowId(args.item),prior=current.snapshot.state.ownedRule.deny;
      const requested=args.direction==='both'?sides:[sides[args.direction==='offering'?0:1]];
      const deny=sides.filter(side=>requested.includes(side)?args.prohibited:prior.includes(side));
      const prohibitions=current.policy.prohibitions.filter(row=>row.id!==id);
      if(deny.length)prohibitions.push({id,targets:{items:[args.item]},deny,reason:'Confirmed Discord administrative prohibition'});
      const next={...current.policy,prohibitions};
      await validateEconomyDocument(next,'exchange-policy-v1.schema.json');
      const bytes=Buffer.from(JSON.stringify(next,null,2)+'\n'),nextDigest=digest(next);
      const destination=current.config.exchangePolicyFile;
      const pathToken=current.tokens.find(row=>row.path===relative(roots.root,destination));
      if(!pathToken||pathToken.sha256!==hash(read(roots.root,destination).bytes))throw Error('Policy target changed');
      temporary=join(dirname(destination),'.typed-policy-'+randomBytes(16).toString('hex')+'.tmp');
      create(temporary,bytes);sync(dirname(temporary));
      let used=false;
      return {
        snapshot:current.snapshot,
        commit(operationId,deadline){
          admitted();lock.assertCurrent();
          const remaining=deadline-now();
          if(used||!identity(operationId)||!Number.isSafeInteger(deadline)||remaining<=0||remaining>1000)
            throw Error('Policy final admission unavailable');
          const expires=monotonicNow()+remaining;
          const expired=()=>now()>=deadline||monotonicNow()>=expires;
          if(journalState(operationId)!=='executing')throw Error('Current durable source admission required');
          used=true;
          if(records().some(row=>row.operationId===operationId))throw Error('Policy operation identity already used; never replay');
          if(digest(captureFiles(current.paths))!==current.snapshot.state.inputsDigest)
            throw Error('Policy inputs changed before commit');
          if(expired())throw Error('Policy final admission expired');
          const record={operationId,target:bound,argumentsDigest,state:'executing',beforePolicyDigest:current.snapshot.state.policyDigest,nextPolicyDigest:nextDigest};
          const file=join(ledger,operationId+'.json');
          create(file,Buffer.from(JSON.stringify(record)));sync(ledger);
          // fsync and final compare consume, never renew, the one-second grant.
          lock.assertCurrent();
          if(expired()||digest(captureFiles(current.paths))!==current.snapshot.state.inputsDigest)
            throw Error('Policy effect uncertain after admission; reconcile, do not replay');
          if(expired())throw Error('Policy final admission expired after comparison');
          const unchanged=current.snapshot.state.policyDigest===nextDigest;
          if(!unchanged){renameSync(temporary,destination);temporary=undefined;sync(dirname(destination))}
          if(digest(JSON.parse(read(roots.root,destination).bytes))!==nextDigest)throw Error('Saved policy mismatch');
          const finished={...record,state:'verified',unchanged};
          const staged=join(ledger,operationId+'.pending');
          create(staged,Buffer.from(JSON.stringify(finished)));renameSync(staged,file);sync(ledger);
          return {operationId,status:'verified',policyDigest:nextDigest,argumentsDigest,unchanged};
        },
        close(){
          try{if(temporary){unlinkSync(temporary);temporary=undefined}}finally{lock.release()}
        }
      };
    }catch(error){
      try{if(temporary)unlinkSync(temporary)}finally{lock.release()}
      throw error;
    }
  }
  function lookup(operationId){
    if(!identity(operationId))throw Error('Invalid policy operation identity');
    return records().find(row=>row.operationId===operationId)??null;
  }
  return Object.freeze({inspect,prepare,lookup});
}
