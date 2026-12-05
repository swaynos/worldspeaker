import assert from 'node:assert/strict';
import test from 'node:test';
import { chmod, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { SessionProvenanceStore } from '../session-provenance.js';

const exec = promisify(execFile);
const moduleUrl = new URL('../session-provenance.js', import.meta.url).href;

test('durable private provenance survives new stores and actual process restart without changing history', async () => {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'ws-provenance-'));
  await chmod(root, 0o700);
  const history = join(root, 'existing-history.json');
  await writeFile(history, '{"private":"preserve exactly"}', { mode: 0o600 });
  try {
    const store = await SessionProvenanceStore.open(root);
    assert.equal(await store.inspect('existing-session'), 'unknown');
    assert.equal(await store.permitsPublication('existing-session'), false);
    // First process commits private provenance; a completely separate process reads it.
    await exec(process.execPath, ['--input-type=module', '-e', `
      const {SessionProvenanceStore} = await import(${JSON.stringify(moduleUrl)});
      await (await SessionProvenanceStore.open(process.argv[1])).markPrivate('existing-session');
    `, root], { timeout: 10_000, maxBuffer: 8192 });
    const result = await exec(process.execPath, ['--input-type=module', '-e', `
      const {SessionProvenanceStore} = await import(${JSON.stringify(moduleUrl)});
      const store = await SessionProvenanceStore.open(process.argv[1]);
      console.log(JSON.stringify([await store.inspect('existing-session'),
        await store.permitsPublication('existing-session'), await store.inspect('other-session')]));
    `, root], { timeout: 10_000, maxBuffer: 8192 });
    assert.deepEqual(JSON.parse(result.stdout), ['private', false, 'unknown']);
    const replacement = await SessionProvenanceStore.open(root);
    assert.equal(await replacement.inspect('existing-session'), 'private');
    await replacement.markPrivate('existing-session');
    assert.equal(await readFile(history, 'utf8'), '{"private":"preserve exactly"}');
    assert.equal((await readdir(root)).length, 2);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('corruption, missing records, unsafe modes and symlinks never authorize session reuse', async () => {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'ws-provenance-'));
  await chmod(root, 0o700);
  try {
    const store = await SessionProvenanceStore.open(root);
    await store.markPrivate('session');
    const [name] = await readdir(root);
    const marker = join(root, name!);
    await writeFile(marker, 'partial interrupted write');
    assert.equal(await store.inspect('session'), 'unavailable');
    await assert.rejects(store.markPrivate('session'));
    assert.equal(await store.permitsPublication('session'), false);
    await rm(marker);
    assert.equal(await store.inspect('session'), 'unknown');
    assert.equal(await store.permitsPublication('session'), false);
    await symlink('/nonexistent', marker);
    assert.equal(await store.inspect('session'), 'unavailable');
    await assert.rejects(store.markPrivate('session'));
    await chmod(root, 0o755);
    assert.equal(await store.inspect('session'), 'unavailable');
    await assert.rejects(SessionProvenanceStore.open(root));
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('caller-written clean claims and gateway-shaped success data cannot enroll existing history', async () => {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'ws-provenance-'));
  await chmod(root, 0o700);
  try {
    const store = await SessionProvenanceStore.open(root);
    await store.markPrivate('existing-session');
    const [name] = await readdir(root);
    const marker = join(root, name!);
    for (const claim of [
      `worldspeaker-clean-session-v1 ${name}\n`,
      JSON.stringify({ ok: true, key: 'existing-session', sessionId: 'claimed-new-session', entry: {} }),
      JSON.stringify({ newlyCreatedSessionId: 'caller-supplied', historyEmpty: true }),
    ]) {
      await writeFile(marker, claim, { mode: 0o600 });
      const restarted = await SessionProvenanceStore.open(root);
      assert.equal(await restarted.inspect('existing-session'), 'unavailable');
      assert.equal(await restarted.permitsPublication('existing-session'), false);
      await assert.rejects(restarted.markPrivate('existing-session'));
      assert.equal(await readFile(marker, 'utf8'), claim, 'do not repair or adopt unverifiable records');
    }
  } finally { await rm(root, { recursive: true, force: true }); }
});
