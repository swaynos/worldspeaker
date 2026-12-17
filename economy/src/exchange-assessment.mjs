import { createHash } from 'node:crypto';
import { validatePlayerRequest } from './player-assessment.mjs';
import { parseRational, compare } from './rational.mjs';

const HASH = /^[a-f0-9]{64}$/u;
const FIELDS = ['schemaVersion', 'playerId', 'context', 'offering', 'reward'];
const ADMIN = new Set([
  'command_block', 'chain_command_block', 'repeating_command_block', 'command_block_minecart',
].map(id => `minecraft:${id}`));

// Called with server-extracted stacks, never a client-selected catalogue, path or price.
export function validateExchangeRequest(request) {
  if (!request || typeof request !== 'object' || Array.isArray(request) ||
      Object.keys(request).length !== FIELDS.length || FIELDS.some(key => !Object.hasOwn(request, key)) ||
      request.schemaVersion !== 3 || typeof request.context !== 'string' || !HASH.test(request.context))
    throw Error('request');
  let nodes = 0;
  function count(stack) {
    if (++nodes > 128) throw Error('limit');
    (stack.contents ?? []).forEach(count);
  }
  for (const side of ['offering', 'reward']) {
    if (!Array.isArray(request[side]) || request[side].length < 1 || request[side].length > 54)
      throw Error('request');
    for (const stack of request[side]) {
      validatePlayerRequest({ schemaVersion: 1, playerId: request.playerId, side: 'reward', stack });
      count(stack);
    }
  }
  return request;
}

function stamp(result) {
  if (!HASH.test(result.catalogueHash) || !HASH.test(result.policyHash)) throw Error('context');
  return createHash('sha256').update(`${result.catalogueHash}:${result.policyHash}`).digest('hex');
}
function administrative(stack) {
  return ADMIN.has(stack.id) || (stack.contents ?? []).some(administrative);
}

export async function assessExchange(root, request, assessWorkspace) {
  validateExchangeRequest(request);
  const assessment = await assessWorkspace(root, {
    offering: request.offering, reward: request.reward,
  }, { requireActive: true });
  const context = stamp(assessment);
  // Recheck both the active catalogue and policy after the potentially expensive assessment.
  const latest = await assessWorkspace(root, { offering: [], reward: [] }, { requireActive: true });
  if (stamp(latest) !== context || context !== request.context) return { status: 'STALE', context: '' };
  const sides = [assessment.offering, assessment.reward];
  let status;
  if ([...request.offering, ...request.reward].some(administrative) ||
      sides.some(side => side.outcome === 'prohibited')) status = 'PROHIBITED';
  else if (sides.some(side => side.outcome !== 'valued' || side.exact !== true)) status = 'UNRESOLVED';
  else {
    // No floating-point prices, zero-valued rewards or estimated-value authorization.
    const offered = parseRational(assessment.offering.total, { positive: true });
    const required = parseRational(assessment.reward.total, { positive: true });
    status = compare(offered, required) >= 0 ? 'APPROVED' : 'INSUFFICIENT';
  }
  return { status, context };
}

export async function runExchangeAssessment(root, input, output, assessWorkspace) {
  try {
    const chunks = [];
    let size = 0;
    for await (const chunk of input) {
      const bytes = Buffer.from(chunk);
      size += bytes.length;
      if (size > 32768) throw Error('limit');
      chunks.push(bytes);
    }
    const request = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    output.write(`${JSON.stringify(await assessExchange(root, request, assessWorkspace))}\n`);
  } catch {
    // No values, arbitrary exception text, paths or private catalogue data cross this boundary.
    output.write('{"status":"UNAVAILABLE","context":""}\n');
  }
}
