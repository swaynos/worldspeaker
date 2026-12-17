import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { exportExchangeManifest, runExchangeManifest } from '../src/exchange-manifest.mjs';
import { inspectWorkspace, assessWorkspace } from '../src/operator.mjs';

const id = 'minecraft:diamond';
const row = { id, count: '1', status: 'known', value: '1' };
const view = () => ({ active: true, stale: false, hash: 'a'.repeat(64), entries: [{ key: id, id }] });
const result = () => ({
  catalogueHash: 'a'.repeat(64), policyHash: 'b'.repeat(64),
  offering: { stacks: [row] }, reward: { stacks: [row] },
});
test('manifest exports deterministic positive exact unit values and independent direction rules', async () => {
  let calls = 0;
  const run = async reward => exportExchangeManifest('/private', async () => view(), async (root, request, options) => {
    assert.equal(root, '/private'); assert.deepEqual(options, { requireActive: true });
    if (calls++ % 2 === 0) assert.deepEqual(request, { offering: [{ id, count: '1' }], reward: [{ id, count: '1' }] });
    return { ...result(), reward: { stacks: [{ ...row, status: reward }] } };
  });
  const a = await run('known'), b = await run('known'), c = await run('prohibited');
  assert.deepEqual(a, b);
  assert.deepEqual(a.values, [{ id, value: '1', offering: true, reward: true }]);
  assert.deepEqual(c.values, [{ id, value: '1', offering: true, reward: false }]);
});
test('unknown, proposed and zero-valued rows cannot become transfer authority', async () => {
  for (const delta of [{ status: 'unresolved', value: null }, { status: 'proposed' }, { value: '0' }]) {
    const value = result(); value.offering.stacks = [{ ...row, ...delta }];
    if (delta.value === '0') value.reward.stacks = value.offering.stacks;
    assert.deepEqual((await exportExchangeManifest('', async () => view(), async () => value)).values, []);
  }
});
test('administrative identities cannot enter a permissive manifest', async () => {
  const forbidden = 'minecraft:command_block';
  const value = result(); value.offering.stacks = value.reward.stacks = [{ ...row, id: forbidden }];
  const selected = { ...view(), entries: [{ id: forbidden, key: forbidden }] };
  assert.deepEqual((await exportExchangeManifest('', async () => selected, async () => value)).values, []);
});
test('inactive, stale, mismatched, changed and inconsistent results fail closed', async () => {
  for (const delta of [{ active: false }, { entries: [] }, { hash: 'c'.repeat(64) }])
    await assert.rejects(exportExchangeManifest('', async () => ({ ...view(), ...delta }), async () => result()));
  for (const field of ['catalogueHash', 'policyHash']) {
    let calls = 0;
    await assert.rejects(exportExchangeManifest('', async () => view(), async () => ({
      ...result(), ...(calls++ ? { [field]: 'c'.repeat(64) } : {}),
    })));
  }
  const bad = result(); bad.reward.stacks = [{ ...row, value: '2' }];
  await assert.rejects(exportExchangeManifest('', async () => view(), async () => bad));
});
test('manifest failures disclose no private diagnostics', async () => {
  let output = '';
  await runExchangeManifest('/private/SECRET', { write: value => output += value },
    async () => { throw Error('PRIVATE_CANARY'); }, assessWorkspace);
  assert.equal(output, '{"schemaVersion":1,"context":"","values":[]}\n');
});
test('real private operator export matches active values and rejects caller-selected catalogue', async t => {
  const base = await mkdtemp(join(tmpdir(), 'ws-manifest-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const root = join(base, 'workspace');
  execFileSync(process.execPath, ['economy/test/prepare-player-runtime.mjs', root]);
  const exported = await exportExchangeManifest(root, inspectWorkspace, assessWorkspace);
  const diamond = exported.values.find(row => row.id === id);
  assert.deepEqual(diamond, { id, value: '1', offering: true, reward: true });
  assert.equal(exported.values.some(row => row.id === 'minecraft:spawner'), false);
  const call = (...extra) => execFileSync(process.execPath,
    ['economy/src/operator.mjs', 'exchange-manifest', '--root', root, ...extra],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  assert.deepEqual(JSON.parse(call()), exported);
  assert.throws(() => call('--hash', 'a'.repeat(64)));
  const policyFile = join(root, 'config/exchange/policy.json');
  const policy = JSON.parse(await readFile(policyFile, 'utf8'));
  policy.prohibitions.push({ id: 'test-reward', targets: { items: [id] }, deny: ['grant_as_reward'], reason: 'test' });
  await writeFile(policyFile, JSON.stringify(policy), { mode: 0o600 });
  assert.equal((await inspectWorkspace(root)).stale, true);
  const updated = await exportExchangeManifest(root, inspectWorkspace, assessWorkspace);
  assert.notEqual(updated.context, exported.context);
  assert.deepEqual(updated.values.find(row => row.id === id), { id, value: '1', offering: true, reward: false });
});
