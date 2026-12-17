import { createHash } from 'node:crypto';
import { parseRational, formatRational, compare } from './rational.mjs';

const HASH = /^[a-f0-9]{64}$/u;
const ID = /^[a-z0-9_.-]+:[a-z0-9_./-]+$/u;
const ADMIN = new Set(['command_block', 'chain_command_block', 'repeating_command_block', 'command_block_minecart'].map(id => `minecraft:${id}`));
function stamp(result) {
  if (!HASH.test(result.catalogueHash) || !HASH.test(result.policyHash)) throw Error('context');
  return createHash('sha256').update(`${result.catalogueHash}:${result.policyHash}`).digest('hex');
}

// Private data-only export. Minecraft adopts one immutable revision on its own thread.
// A changed operator workspace is not permission for a half-old, half-new world effect.
export async function exportExchangeManifest(root, inspectWorkspace, assessWorkspace) {
  const view = await inspectWorkspace(root);
  if (!view.active || !Array.isArray(view.entries)) throw Error('inactive');
  // inspect's stale flag also includes compatible policy-only updates. The active-only
  // assessor below is authoritative for snapshot, engine and valuation compatibility.
  const ids = [...new Set(view.entries.filter(row => row.key === row.id).map(row => row.id))].sort();
  if (ids.length < 1 || ids.length > 10000 || ids.some(id => typeof id !== 'string' || id.length > 256 || !ID.test(id)))
    throw Error('registry');
  const stacks = ids.map(id => ({ id, count: '1' }));
  const result = await assessWorkspace(root, { offering: stacks, reward: stacks }, { requireActive: true });
  const context = stamp(result);
  if (result.catalogueHash !== view.hash) throw Error('stale');
  if (result.offering.stacks.length !== ids.length || result.reward.stacks.length !== ids.length) throw Error('rows');
  const values = [];
  for (let index = 0; index < ids.length; index++) {
    const id = ids[index], offering = result.offering.stacks[index], reward = result.reward.stacks[index];
    if (offering.id !== id || reward.id !== id || offering.count !== '1' || reward.count !== '1') throw Error('rows');
    if (![offering, reward].every(row => ['known', 'prohibited'].includes(row.status) && row.value !== null)) continue;
    const a = parseRational(offering.value, { nonNegative: true });
    const b = parseRational(reward.value, { nonNegative: true });
    if (compare(a, b) !== 0) throw Error('inconsistent');
    if (a.n === 0n || ADMIN.has(id)) continue;
    values.push({ id, value: formatRational(a), offering: offering.status === 'known', reward: reward.status === 'known' });
  }
  const latest = await assessWorkspace(root, { offering: [], reward: [] }, { requireActive: true });
  if (stamp(latest) !== context) throw Error('stale');
  const manifest = { schemaVersion: 1, context, values };
  if (Buffer.byteLength(JSON.stringify(manifest)) > 2 * 1024 * 1024) throw Error('limit');
  return manifest;
}

export async function runExchangeManifest(root, output, inspectWorkspace, assessWorkspace) {
  try {
    output.write(`${JSON.stringify(await exportExchangeManifest(root, inspectWorkspace, assessWorkspace))}\n`);
  } catch {
    output.write('{"schemaVersion":1,"context":"","values":[]}\n');
  }
}
