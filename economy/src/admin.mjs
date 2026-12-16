import {createServer} from 'node:https';
import {createHash} from 'node:crypto';
import {prepareRuntimeRoot,loadOperatorConfig,readSnapshot,replaceExchangePolicy} from './config.mjs';
import {activateWorkspace,buildWorkspace,assessWorkspace,inspectWorkspace,replaySavedInput} from './operator.mjs';

async function execute(root, command) {
  if (command === 'refresh') {
    const draft = await buildWorkspace(root);
    return `Built ${draft.hash}. ${draft.entryCount} entries. Active selection unchanged.`;
  }
  const activation = /^activate ([a-f0-9]{64})$/u.exec(command);
  if (activation) {
    await activateWorkspace(root,activation[1]);
    const selected = await inspectWorkspace(root);
    if (!selected.active || selected.stale || selected.hash !== activation[1]) throw Error('unverified');
    return `Active ${selected.hash}.`;
  }
  const view = await inspectWorkspace(root);
  if (!view.active) throw Error('inactive');
  if (command === 'recalculate') {
    const result = await replaySavedInput(root,{hash:view.hash});
    return `Recalculated saved inputs: ${result.hash}. ${result.activationCompatible ? 'Current' : 'Historical only'}.`;
  }
  const match = /^(inspect|prohibit) ([a-z0-9_.-]+:[a-z0-9_./-]+)$/u.exec(command);
  if (!match) throw Error('syntax');
  const [,op,id] = match;
  if (op === 'inspect') {
    const entry = view.entries.find(e=>e.key===id);
    if (!entry) throw Error('unknown');
    const stack = [{id,count:'1'}];
    const result = await assessWorkspace(root,{offering:stack,reward:stack},{requireActive:true});
    return `${id}: ${entry.effectiveValue ?? 'unknown'} DE. Offering: ${result.offering.outcome}. Reward: ${result.reward.outcome}.`;
  }
  const roots = await prepareRuntimeRoot(root);
  if (!(await readSnapshot(roots)).items.some(item=>item.id===id)) throw Error('unknown');
  const {exchangePolicy:policy,exchangePolicyFile:file} = await loadOperatorConfig(roots);
  const key = 'discord-'+createHash('sha256').update(id).digest('hex');
  const previous = policy.prohibitions.find(p=>p.id===key);
  if (!previous) {
    const rule = {id:key,targets:{items:[id]},deny:['accept_as_offering','grant_as_reward'],reason:'Discord administrator prohibition'};
    await replaceExchangePolicy(roots,file,{...policy,prohibitions:[...policy.prohibitions,rule]});
  }
  const current = await loadOperatorConfig(roots);
  const saved = current.exchangePolicy.prohibitions.find(p=>p.id===key);
  if (!saved?.targets.items?.includes(id) || !['accept_as_offering','grant_as_reward'].every(side=>saved.deny.includes(side))) throw Error('unverified');
  return `${id} prohibited in both directions.`;
}

// Operator-side endpoint. Configure a dedicated client CA and pin the companion identity.
export function adminServer(root,{ca,cert,key,clientFingerprint}) {
  let busy=false;
  return createServer({ca,cert,key,requestCert:true,rejectUnauthorized:true,minVersion:'TLSv1.3',requestTimeout:10000},async(req,res)=>{
    if (!req.socket.authorized || !clientFingerprint || req.socket.getPeerCertificate().fingerprint256!==clientFingerprint || req.method!=='POST'||req.url!=='/v1/economy') {
      res.writeHead(403).end();return;
    }
    if (busy) {res.writeHead(409).end();return;}
    busy=true;
    try {
      let command='';
      for await (const chunk of req) {
        if (command.length+chunk.length>256) throw Error('limit');
        command+=chunk.toString('utf8');
      }
      res.end(await execute(root,command));
    } catch {res.writeHead(400).end();} finally {busy=false;}
  });
}
