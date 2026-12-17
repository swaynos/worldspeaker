import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { assessWorkspace } from '../src/operator.mjs';
import { assessRepository } from '../src/repository-assessment.mjs';
import { assessExchange, validateExchangeRequest, runExchangeAssessment } from '../src/exchange-assessment.mjs';

const playerId = '00000000-0000-4000-8000-000000000001';
const stack = { id: 'minecraft:diamond', count: '1' };
const context = createHash('sha256').update(`${'a'.repeat(64)}:${'b'.repeat(64)}`).digest('hex');
const request = () => ({ schemaVersion: 3, playerId, context, offering: [stack], reward: [stack] });
const assessment = (offering = '1', reward = '1') => ({
  catalogueHash: 'a'.repeat(64), policyHash: 'b'.repeat(64),
  offering: { outcome: 'valued', exact: true, total: offering },
  reward: { outcome: 'valued', exact: true, total: reward },
});

test('parity assessment uses exact private values and active-only server-selected catalogue', async () => {
  const input = request(), before = structuredClone(input);
  let calls = 0;
  const result = await assessExchange('/private/server', input, async (root, data, options) => {
    assert.equal(root, '/private/server');
    assert.deepEqual(options, { requireActive: true });
    assert.deepEqual(data, calls++ ? { offering: [], reward: [] } : { offering: input.offering, reward: input.reward });
    return assessment();
  });
  assert.deepEqual(result, { status: 'APPROVED', context });
  assert.equal(calls, 2);
  assert.deepEqual(input, before);
});
test('fractional parity has no floating-point or splitting allowance', async () => {
  for (const [offered, required, status] of [
    ['1/3', '1/3', 'APPROVED'], ['2/3', '1/3', 'APPROVED'],
    ['333333333333333333/1000000000000000000', '1/3', 'INSUFFICIENT'],
    ['1/10', '1/5', 'INSUFFICIENT'],
  ]) assert.equal((await assessExchange('', request(), async () => assessment(offered, required))).status, status);
});
test('prohibitions and unresolved or estimated valuations cannot authorize effects', async () => {
  for (const side of ['offering', 'reward']) for (const outcome of ['prohibited', 'unresolved', 'estimated']) {
    const value = assessment(); value[side] = { ...value[side], outcome };
    assert.equal((await assessExchange('', request(), async () => value)).status,
      outcome === 'prohibited' ? 'PROHIBITED' : 'UNRESOLVED');
  }
  const value = assessment(); value.reward.exact = false;
  assert.equal((await assessExchange('', request(), async () => value)).status, 'UNRESOLVED');
});
test('zero or negative values never manufacture a free reward', async () => {
  for (const [offered, reward] of [['0', '1'], ['1', '0'], ['-1', '1'], ['1', '-1']])
    await assert.rejects(assessExchange('', request(), async () => assessment(offered, reward)));
});
test('a changed catalogue, policy or prior selection context invalidates the assessment', async () => {
  for (const field of ['catalogueHash', 'policyHash']) {
    let calls = 0;
    assert.deepEqual(await assessExchange('', request(), async () => ({
      ...assessment(), ...(calls++ ? { [field]: 'c'.repeat(64) } : {}),
    })), { status: 'STALE', context: '' });
  }
  assert.deepEqual(await assessExchange('', { ...request(), context: '0'.repeat(64) }, async () => assessment()),
    { status: 'STALE', context: '' });
});
test('administrative identities are prohibited even if a permissive catalogue values them', async () => {
  for (const id of ['command_block', 'chain_command_block', 'repeating_command_block', 'command_block_minecart'])
    for (const side of ['offering', 'reward']) {
      const input = request(); input[side] = [{ id: `minecraft:${id}`, count: '1' }];
      assert.equal((await assessExchange('', input, async () => assessment())).status, 'PROHIBITED');
    }
});
test('exchange boundary rejects caller-selected paths, prices, policy, catalogue and empty sides', () => {
  for (const key of ['root', 'price', 'policy', 'hash', 'mode', 'requireActive', 'consent'])
    assert.throws(() => validateExchangeRequest({ ...request(), [key]: 'PRIVATE_CANARY' }));
  for (const side of ['offering', 'reward']) for (const list of [[], Array(55).fill(stack), null])
    assert.throws(() => validateExchangeRequest({ ...request(), [side]: list }));
  for (const count of ['0', '-1', '1/2', '1000000', 1])
    assert.throws(() => validateExchangeRequest({ ...request(), reward: [{ ...stack, count }] }));
  assert.throws(() => validateExchangeRequest({ ...request(), playerId: 'other' }));
});
test('stream errors and private failures produce only a bounded unavailable response', async () => {
  for (const body of ['{', 'é'.repeat(17000), JSON.stringify(request())]) {
    let output = '';
    await runExchangeAssessment('/private/SECRET', Readable.from([body]), { write: value => output += value },
      async () => { throw Error('PRIVATE_CANARY'); });
    assert.equal(output, '{"status":"UNAVAILABLE","context":""}\n');
  }
});
test('real closed-stdin CLI authorizes parity using an active catalogue and rejects extra options', async t => {
  const base = await mkdtemp(join(tmpdir(), 'ws-exchange-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const root = join(base, 'workspace');
  execFileSync(process.execPath, ['economy/test/prepare-player-runtime.mjs', root]);
  const selected = await assessRepository(root, {
    schemaVersion: 2, playerId, side: 'offering', selectionId: playerId, revision: '1', stacks: [stack],
  }, assessWorkspace);
  const input = { ...request(), context: selected.context };
  const call = (...extra) => execFileSync(process.execPath,
    ['economy/src/operator.mjs', 'exchange-assess', '--root', root, ...extra],
    { input: JSON.stringify(input), encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] });
  assert.deepEqual(JSON.parse(call()), { status: 'APPROVED', context: selected.context });
  input.offering = [{ ...stack, id: 'minecraft:unknown' }];
  assert.equal(JSON.parse(call()).status, 'UNRESOLVED');
  assert.throws(() => call('--hash', 'a'.repeat(64)));
});
