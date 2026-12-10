import { createHash } from 'node:crypto';
import { validatePlayerRequest, qualitativeResult } from './player-assessment.mjs';
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u;
const HASH = /^[0-9a-f]{64}$/u;
const ADMIN = new Set(['command_block', 'chain_command_block', 'repeating_command_block', 'command_block_minecart'].map(id => `minecraft:${id}`));
function exact(value, fields) {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).length !== fields.length || fields.some(key => !Object.hasOwn(value, key))) throw Error('request');
}
export function validateRepositoryRequest(request) {
  exact(request, ['schemaVersion', 'playerId', 'side', 'selectionId', 'revision', 'stacks']);
  if (request.schemaVersion !== 2 || request.side !== 'offering' || typeof request.playerId !== 'string' || !UUID.test(request.playerId) ||
      typeof request.selectionId !== 'string' || !UUID.test(request.selectionId) || typeof request.revision !== 'string' ||
      !/^[1-9][0-9]{0,18}$/u.test(request.revision) || BigInt(request.revision) > 9223372036854775807n ||
      !Array.isArray(request.stacks) || request.stacks.length > 54) throw Error('request');
  let nodes = 0;
  function count(stack) { if (++nodes > 128) throw Error('limit'); (stack.contents ?? []).forEach(count); }
  for (const stack of request.stacks) {
    validatePlayerRequest({ schemaVersion: 1, playerId: request.playerId, side: 'reward', stack });
    count(stack);
  }
  return request;
}
function stamp(result) {
  if (!HASH.test(result.catalogueHash) || !HASH.test(result.policyHash)) throw Error('context');
  return createHash('sha256').update(`${result.catalogueHash}:${result.policyHash}`).digest('hex');
}
function administrative(stack) { return ADMIN.has(stack.id) || (stack.contents ?? []).some(administrative); }
export async function assessRepository(root, request, assessWorkspace) {
  validateRepositoryRequest(request);
  const result = await assessWorkspace(root, { offering: request.stacks, reward: [] }, { requireActive: true });
  const context = stamp(result);
  // Detect activation/policy changes during the calculation, without exposing catalogue contents.
  const latest = await assessWorkspace(root, { offering: [], reward: [] }, { requireActive: true });
  if (stamp(latest) !== context) return { status: 'STALE', context: '' };
  const status = request.stacks.length === 0 ? 'UNRESOLVED' : request.stacks.some(administrative)
    ? 'PROHIBITED' : qualitativeResult(result, 'offering');
  return { status, context };
}
export async function verifyRepository(root, request, assessWorkspace) {
  exact(request, ['schemaVersion', 'context']);
  if (request.schemaVersion !== 2 || typeof request.context !== 'string' || !HASH.test(request.context)) throw Error('request');
  const result = await assessWorkspace(root, { offering: [], reward: [] }, { requireActive: true });
  const context = stamp(result);
  return { status: context === request.context ? 'VALUED' : 'STALE', context };
}
export async function runRepositoryAssessment(root, verify, input, output, assessWorkspace) {
  try {
    let body = '';
    for await (const chunk of input) { body += chunk; if (Buffer.byteLength(body) > 32768) throw Error('limit'); }
    const result = await (verify ? verifyRepository : assessRepository)(root, JSON.parse(body), assessWorkspace);
    output.write(`${JSON.stringify(result)}\n`);
  } catch { output.write('{"status":"UNAVAILABLE","context":""}\n'); }
}
