// The live assessor is injected by the operator. Never import its CLI entrypoint here.
const ADMIN = new Set(['command_block', 'chain_command_block', 'repeating_command_block', 'command_block_minecart'].map(id => `minecraft:${id}`));
const SIDES = new Set(['reward']); // Offering sources must use the world-repository boundary.
function keys(value, allowed, required = allowed) {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).some(key => !allowed.includes(key)) ||
      required.some(key => !Object.hasOwn(value, key))) throw new Error('invalid request');
}
export function validatePlayerRequest(request) {
  keys(request, ['schemaVersion', 'playerId', 'side', 'stack']);
  if (request.schemaVersion !== 1 || !SIDES.has(request.side) ||
      !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u.test(request.playerId)) throw new Error('invalid identity');
  let nodes = 0;
  function stack(item, depth) {
    if (++nodes > 128 || depth > 8) throw new Error('limit');
    keys(item, ['id', 'count', 'components', 'contents'], ['id', 'count']);
    if (typeof item.id !== 'string' || item.id.length > 256 || !/^[a-z0-9_.-]+:[a-z0-9_./-]+$/u.test(item.id) ||
        typeof item.count !== 'string' || !/^[1-9][0-9]{0,5}$/u.test(item.count)) throw new Error('invalid stack');
    if (item.components !== undefined) {
      keys(item.components, ['unsupported']);
      if (item.components.unsupported !== true) throw new Error('unsupported component schema');
    }
    if (item.contents !== undefined) {
      if (!Array.isArray(item.contents) || item.contents.length > 128) throw new Error('limit');
      item.contents.forEach(child => stack(child, depth + 1));
    }
  }
  stack(request.stack, 0);
  return request;
}
export function qualitativeResult(assessment, side) {
  const result = assessment[side];
  if (result.outcome === 'prohibited') return 'PROHIBITED';
  if (result.outcome !== 'valued') return 'UNRESOLVED';
  // A factual owner-authored rule marker, not an invented price band or bargaining promise.
  const owner = result.stacks.some(stack => (stack.valuation?.appliedRules?.length ?? 0) > 0);
  return owner ? 'OWNER_RULE' : 'VALUED';
}
export async function assessPlayer(root, request, assessWorkspace) {
  if (typeof assessWorkspace !== 'function') throw new Error('live assessor required');
  validatePlayerRequest(request);
  // Always use the active live catalogue and current policy. No client-selected paths/hash/mode.
  const assessment = await assessWorkspace(root, {
    offering: request.side === 'offering' ? [request.stack] : [],
    reward: request.side === 'reward' ? [request.stack] : [],
  }, { requireActive: true });
  function administrative(stack) {
    return ADMIN.has(stack.id) || (stack.contents ?? []).some(administrative);
  }
  // These administrative IDs are a non-overridable floor on both sides.
  return administrative(request.stack) ? 'PROHIBITED' : qualitativeResult(assessment, request.side);
}
export async function runPlayerAssessment(root, input = process.stdin, output = process.stdout, assessWorkspace) {
  try {
    let body = '';
    for await (const chunk of input) {
      body += chunk;
      if (Buffer.byteLength(body) > 32768) throw new Error('limit');
    }
    const token = await assessPlayer(root, JSON.parse(body), assessWorkspace);
    output.write(`${token}\n`);
  } catch {
    // No catalogue fields, internal exception text, filesystem paths, or pricing cross this boundary.
    output.write('UNAVAILABLE\n');
  }
}
