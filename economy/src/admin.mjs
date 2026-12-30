import {createServer} from 'node:https';
import {createHash} from 'node:crypto';
import {prepareRuntimeRoot,loadOperatorConfig,readSnapshot,replaceExchangePolicy} from './config.mjs';
import {previousSelection,saveOwnerRule,removeOwnerRule,diffWorkspace,restoreWorkspace,activateWorkspace,buildWorkspace,assessWorkspace,inspectWorkspace,replaySavedInput} from './operator.mjs';

async function execute(root, command) {
  if (command === 'refresh') {
    const draft = await buildWorkspace(root);
    return `Built ${draft.hash}. ${draft.entryCount} entries. Operator selection unchanged.`;
  }
  const activation = /^activate ([a-f0-9]{64})$/u.exec(command);
  if (activation) {
    await activateWorkspace(root,activation[1]);
    const selected = await inspectWorkspace(root);
    if (!selected.active || selected.stale || selected.hash !== activation[1]) throw Error('unverified');
    return `Operator selection ${selected.hash}. Minecraft adoption: unconfirmed.`;
  }
  const view = await inspectWorkspace(root);
  if (!view.active) throw Error('inactive');
  if (command === 'recalculate') {
    const result = await replaySavedInput(root,{hash:view.hash});
    return `Recalculated saved inputs: ${result.hash}. ${result.activationCompatible ? 'Current' : 'Historical only'}.`;
  }
  if (command === 'status') return `Operator selection ${view.hash}. ${view.stale ? 'Inputs changed' : 'Inputs current'}. Previous: ${await previousSelection(root) ?? 'none'}. Minecraft adoption: unconfirmed.`;
  const selection = /^(compare|rollback) ([a-f0-9]{64}) ([a-f0-9]{64})$/u.exec(command);
  if (selection) {
    const [,action,active,target] = selection;
    if (action === 'compare') {
      const {changes} = await diffWorkspace(root,active,target);
      const sample = changes.slice(0,4).map(c=>`${c.id}: ${c.before?.effectiveValue ?? '-'} to ${c.after?.effectiveValue ?? '-'}`);
      return `${changes.length} ${changes.length===1?'change':'changes'}. ${sample.join('; ').slice(0,380)}`;
    }
    if (view.hash !== active) throw Error('stale');
    await restoreWorkspace(root,undefined,{active,target});
    const restored = await inspectWorkspace(root);
    if (!restored.active || restored.stale || restored.hash !== target) throw Error('unverified');
    return `Operator restored ${target}. Minecraft adoption: unconfirmed.`;
  }
  const preference = /^prefer ([a-z0-9_.-]+:[a-z0-9_./-]+) ([1-9][0-9]{0,8}) ([1-9][0-9]{0,11}(?:\/[1-9][0-9]{0,11})?) (none|family|recipes|both)$/u.exec(command);
  if (preference) {
    const [,id,quantity,value,influence] = preference;
    if (['minecraft:diamond','minecraft:diamond_block'].includes(id)) throw Error('fixed anchor');
    const result = await saveOwnerRule(root,{id,quantity,value,influence});
    return `Saved ${quantity} ${id} = ${value} DE (${influence}). ${result.recipeConflictCount} recipe conflicts. Refresh and activate to apply.`;
  }
  const match = /^(inspect|unprefer|prohibit|permit) ([a-z0-9_.-]+:[a-z0-9_./-]+)(?: (offering|reward|both))?$/u.exec(command);
  if (!match) throw Error('syntax');
  const [,op,id,direction] = match;
  if (direction && !['prohibit','permit'].includes(op)) throw Error('syntax');
  if (op === 'unprefer') {
    await removeOwnerRule(root,id);
    return `Removed ${id} preference. Refresh and activate to apply.`;
  }
  if (op === 'inspect') {
    const entry = view.entries.find(e=>e.key===id);
    if (!entry) throw Error('unknown');
    const stack = [{id,count:'1'}];
    const result = await assessWorkspace(root,{offering:stack,reward:stack},{requireActive:true});
    const evidence = view.acquisition?.byItem?.[id];
    return `${id}: ${entry.effectiveValue ?? 'unknown'} DE. Offering: ${result.offering.outcome}. Reward: ${result.reward.outcome}.` + (evidence ? ` ${evidence.note}.` : '');
  }
  const roots = await prepareRuntimeRoot(root);
  if (!(await readSnapshot(roots)).items.some(item=>item.id===id)) throw Error('unknown');
  const {exchangePolicy:policy,exchangePolicyFile:file} = await loadOperatorConfig(roots);
  const key = 'discord-'+createHash('sha256').update(id).digest('hex');
  const previous = policy.prohibitions.find(p=>p.id===key);
  if (previous && (previous.targets.items?.length!==1 || previous.targets.items[0]!==id || Object.keys(previous.targets).length!==1)) throw Error('foreign rule');
  const sides = ['accept_as_offering','grant_as_reward'];
  const requested = direction==='offering' ? [sides[0]] : direction==='reward' ? [sides[1]] : sides;
  if (op==='permit' && !direction) throw Error('direction required');
  const deny = sides.filter(side=>requested.includes(side) ? op==='prohibit' : previous?.deny.includes(side));
  if (JSON.stringify(previous?.deny ?? [])!==JSON.stringify(deny)) {
    const prohibitions = policy.prohibitions.filter(p=>p.id!==key);
    if (deny.length) prohibitions.push({id:key,targets:{items:[id]},deny,reason:'Discord administrator prohibition'});
    await replaceExchangePolicy(roots,file,{...policy,prohibitions},{expectedPolicy:policy});
  }
  const current = await loadOperatorConfig(roots);
  const saved = current.exchangePolicy.prohibitions.find(p=>p.id===key);
  if (JSON.stringify(saved?.deny ?? [])!==JSON.stringify(deny)) throw Error('unverified');
  const scope = requested.length===2 ? 'both directions' : direction;
  return (op==='prohibit' ? `${id} prohibited in ${scope}.` : `${id}: Discord prohibition cleared for ${scope}. Other restrictions still apply.`) + ' Minecraft adoption: unconfirmed.';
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
