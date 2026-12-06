import assert from 'node:assert/strict';
import test from 'node:test';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, writeFile, rm, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer, type AddressInfo } from 'node:net';
import type { OpenClawConfig, OpenClawPluginApi } from 'openclaw/plugin-sdk/channel-core';
import { resolveAgentRoute } from 'openclaw/plugin-sdk/routing';
import { authenticatedSourceAdapter } from '../authenticated-source.js';
import { registerPublicActivation } from '../public-activation.js';
import { setAcknowledgementContextUpdater, worldspeakerChannel } from '../channel.js';
import { DEPLOYMENT } from '../generated/deployment.js';

const sink = () => ({
  captureEnvelope: async () => { throw new Error('no model turns in activation tests'); },
  prepareEnvelope: async () => { throw new Error('no private fallback'); },
  captureServerDispatch: async () => { throw new Error('no reports'); },
  enqueueServerDispatch: async () => { throw new Error('no private fallback'); },
  capturePublicEnvelope: async () => { throw new Error('no model turns in activation tests'); },
  preparePublicEnvelope: async () => { throw new Error('no model turns in activation tests'); },
  enqueuePublicServerDispatch: async () => ({ enqueued: true }),
});
type Handler = Parameters<OpenClawPluginApi['registerGatewayMethod']>[1];
type Store = Map<string, { key: string; receipt: string; generation: string; sessionId: string }>;

async function fixture(store: Store = new Map(), bindSource = true) {
  const directory = await mkdtemp(join(await realpath(tmpdir()), 'worldspeaker-public-activation-'));
  const listener = createServer();
  await new Promise<void>((resolve) => listener.listen(0, '127.0.0.1', resolve));
  const port = (listener.address() as AddressInfo).port;
  await new Promise<void>((resolve) => listener.close(() => resolve()));
  const binding = { serverId: 'activation', worldId: 'activation', characterId: 'activation', agentId: 'activation' };
  const credentialFile = join(directory, 'credential');
  const configFile = join(directory, 'startup.json');
  await writeFile(credentialFile, randomBytes(32).toString('base64url'), { mode: 0o600 });
  const bundle = {
    schemaVersion: 1, binding,
    server: { endpoint: `ws://127.0.0.1:${port}`, acknowledgementTemplate: 'Hello {player}',
      characterDisplayName: 'Archivist', conversationAllowedPlayers: [] },
    companion: { bindHost: '127.0.0.1', port, deploymentId: DEPLOYMENT.deploymentId, manifestSha256: DEPLOYMENT.manifestSha256 },
    abilityPolicy: { schemaVersion: 1, revision: 0, grants: [], denials: [], protection: { externalClaimsMode: 'REQUIRED' } },
    credentialFile,
  };
  await writeFile(configFile, JSON.stringify(bundle), { mode: 0o600 });
  const cfg = {
    agents: { entries: { activation: {} } },
    channels: { worldspeaker: { enabled: true, configFile } },
    models: { providers: { closed: { api: 'openai-completions', baseUrl: 'http://127.0.0.1:19876/v1',
      models: [{ id: 'local', name: 'local', reasoning: false, input: ['text'],
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 8192, maxTokens: 256 }] } } },
  } as OpenClawConfig;
  const lifecycle = new AbortController();
  const runtime = { routing: { resolveAgentRoute } } as OpenClawPluginApi['runtime']['channel'];
  let handler!: Handler;
  let dispose!: () => void | Promise<void>;
  let task: Promise<unknown> | undefined;
  let abort: AbortController | undefined;
  let enrollments = 0;
  let starts = 0;
  let stops = 0;
  let valid = true;
  let admitHook: () => Promise<void> = async () => {};
  const api = {
    registrationMode: 'full',
    config: cfg,
    lifecycle: { signal: lifecycle.signal, onDispose: (fn: typeof dispose) => { dispose = fn; return () => {}; } },
    runtime: {
      channel: runtime, config: { current: () => cfg },
      agent: { session: {
        async admitCreateOnly(input: { key: string; idempotencyKey: string; bindingDigest: string }) {
          enrollments++;
          const key = input.idempotencyKey + ':' + input.bindingDigest;
          const prior = store.get(input.key);
          if (prior && prior.key !== key) throw new Error('SESSION_EXISTS');
          const receipt = prior ?? { key, receipt: randomUUID(), generation: randomUUID(), sessionId: randomUUID() };
          store.set(input.key, receipt);
          await admitHook();
          return receipt;
        },
        verifyEnrollment: async () => valid,
      } },
    },
    registerGatewayMethod(name: string, fn: Handler, options: { scope: string }) {
      assert.equal(name, 'worldspeaker.public.activate');
      assert.equal(options.scope, 'operator.admin');
      handler = fn;
    },
  } as unknown as OpenClawPluginApi;
  const context = {
    async stopChannel() { stops++; abort?.abort(); await task; task = undefined; },
    async startChannel() {
      starts++;
      abort = new AbortController();
      const account = worldspeakerChannel.config.resolveAccount(cfg);
      task = Promise.resolve(worldspeakerChannel.gateway!.startAccount!({
        cfg, account, abortSignal: abort.signal, channelRuntime: runtime,
      } as never)).catch(() => {});
      return new Map([['default', { status: 'handed-off' }]]);
    },
  };
  const invoke = async (params: Record<string, unknown>, authorized = true, hostContext = context) => {
    let response: { ok: boolean; value: unknown } | undefined;
    await handler({
      params, context: hostContext,
      client: { connect: { role: 'operator', scopes: authorized ? ['operator.admin'] : ['operator.read'] } },
      hasCurrentClientAuthority: () => authorized,
      signal: new AbortController().signal,
      respond: (ok: boolean, value: unknown) => { response = { ok, value }; },
    } as never);
    assert.ok(response);
    return response;
  };
  setAcknowledgementContextUpdater(async () => { throw new Error('ordinary updater forbidden'); });
  registerPublicActivation(api);
  if (bindSource) authenticatedSourceAdapter.bind(sink());
  return {
    cfg, port, directory, configFile, bundle, context, runtime, invoke, store,
    counts: () => ({ enrollments, starts, stops }),
    stale: () => { valid = false; },
    admitHook: (hook: () => Promise<void>) => { admitHook = hook; },
    async cleanup() {
      lifecycle.abort(); await dispose(); await context.stopChannel();
      await rm(directory, { recursive: true, force: true });
    },
  };
}
const input = () => ({ operationId: randomUUID(), providerId: 'closed', modelId: 'local' });

test('registered admin activation blocks automatic legacy startup and unauthorized/extra authority input before mutation', async () => {
  const f = await fixture();
  try {
    const account = worldspeakerChannel.config.resolveAccount(f.cfg);
    await assert.rejects(worldspeakerChannel.gateway!.startAccount!({
      cfg: f.cfg, account, abortSignal: new AbortController().signal, channelRuntime: f.runtime,
    } as never), /PUBLIC-ACTIVATION-REQUIRED/u);
    assert.equal((await f.invoke(input(), false)).ok, false);
    assert.equal((await f.invoke({ ...input(), receipt: 'caller-fabricated' })).ok, false);
    assert.deepEqual(f.counts(), { enrollments: 0, starts: 0, stops: 0 });
  } finally { await f.cleanup(); }
});

test('activation derives route, starts actual listener once, coalesces exact concurrent repeats and rejects conflicts/stale state', async () => {
  const f = await fixture();
  try {
    const request = input();
    const [first, concurrent] = await Promise.all([f.invoke(request), f.invoke(request)]);
    assert.equal(first.ok, true);
    assert.deepEqual(first, concurrent);
    assert.equal((first.value as { status: string }).status, 'listening');
    assert.match((first.value as { sessionKey: string }).sessionKey, /^agent:activation:worldspeaker:/u);
    assert.equal((await f.invoke(request)).ok, true);
    assert.equal((await f.invoke(input())).ok, false);
    assert.equal(f.counts().starts, 1);
    assert.equal(f.counts().enrollments, 1);
    f.stale();
    assert.equal((await f.invoke(request)).ok, false);
    assert.equal(f.counts().starts, 1);
  } finally { await f.cleanup(); }
});

for (const mutation of ['config', 'file', 'sink'] as const) {
  test(`activation refuses ${mutation} change across enrollment await without opening listener`, async () => {
    const f = await fixture();
    try {
      f.admitHook(async () => {
        if (mutation === 'config') f.cfg.models!.providers!.closed!.baseUrl = 'http://127.0.0.1:19877/v1';
        if (mutation === 'file') await writeFile(f.configFile, JSON.stringify({
          ...f.bundle, server: { ...f.bundle.server, characterDisplayName: 'Changed' },
        }), { mode: 0o600 });
        if (mutation === 'sink') authenticatedSourceAdapter.bind(sink());
      });
      const request = input();
      assert.equal((await f.invoke(request)).ok, false);
      assert.equal((await f.invoke(request)).ok, false);
      assert.equal(f.counts().enrollments, 1);
      assert.equal(f.counts().starts, 0);
      assert.equal(f.store.size, 1, 'successful enrollment is retained, never reset');
    } finally { await f.cleanup(); }
  });
}

test('enrollment success followed by actual bind failure stays stopped and never repeats startup/enrollment', async () => {
  const f = await fixture();
  const foreign = createServer();
  await new Promise<void>((resolve) => foreign.listen(f.port, '127.0.0.1', resolve));
  try {
    const request = input();
    assert.equal((await f.invoke(request)).ok, false);
    assert.equal((await f.invoke(request)).ok, false);
    assert.equal(f.counts().enrollments, 1);
    assert.equal(f.counts().starts, 1);
    assert.equal(f.store.size, 1);
  } finally {
    await new Promise<void>((resolve) => foreign.close(() => resolve()));
    await f.cleanup();
  }
});

test('new registration cannot resume an earlier generation, even with same operator operation ID', async () => {
  const store: Store = new Map();
  const first = await fixture(store);
  const request = input();
  try { assert.equal((await first.invoke(request)).ok, true); } finally { await first.cleanup(); }
  const next = await fixture(store);
  try {
    assert.equal((await next.invoke(request)).ok, false);
    assert.equal(next.counts().starts, 0);
    assert.equal(store.size, 1);
  } finally { await next.cleanup(); }
});

for (const enrollment of ['resolves', 'rejects'] as const) {
  test(`retired activation whose enrollment ${enrollment} cannot stop its successor`, async () => {
    const first = await fixture();
    let next: Awaited<ReturnType<typeof fixture>> | undefined;
    let activeContext = first.context;
    // The host routes account-wide calls to the current registration, including
    // calls made through a predecessor's retained RPC context.
    const hostContext = {
      stopChannel: () => activeContext.stopChannel(),
      startChannel: () => activeContext.startChannel(),
    };
    let entered!: () => void;
    const enrolling = new Promise<void>((resolve) => { entered = resolve; });
    let release!: () => void;
    const suspended = new Promise<void>((resolve) => { release = resolve; });
    first.admitHook(async () => {
      entered();
      await suspended;
      if (enrollment === 'rejects') throw new Error('enrollment failed');
    });
    const request = input();
    const pending = first.invoke(request, true, hostContext);
    try {
      await enrolling;
      next = await fixture();
      activeContext = next.context;
      const successorRequest = input();
      assert.equal((await next.invoke(successorRequest, true, hostContext)).ok, true);
      const successorCounts = next.counts();
      assert.deepEqual(successorCounts, { enrollments: 1, starts: 1, stops: 1 });

      release();
      assert.equal((await pending).ok, false);
      assert.deepEqual(next.counts(), successorCounts, 'retired cleanup must not stop the current account');
      assert.equal((await next.invoke(successorRequest, true, hostContext)).ok, true,
        'successor must remain running after predecessor failure');
      assert.equal((await first.invoke(request, true, hostContext)).ok, false);
      assert.deepEqual(first.counts(), { enrollments: 1, starts: 0, stops: 1 });
      assert.deepEqual(next.counts(), successorCounts, 'retired activation must not replay');
    } finally {
      release();
      await pending;
      await first.cleanup();
      await next?.cleanup();
    }
  });
}

test('activation refuses missing public capability before enrollment and does not retry after later binding', async () => {
  const f = await fixture();
  try {
    const { capturePublicEnvelope: _capture, preparePublicEnvelope: _prepare,
      enqueuePublicServerDispatch: _enqueue, ...privateSink } = sink();
    authenticatedSourceAdapter.bind(privateSink);
    const request = input();
    assert.equal((await f.invoke(request)).ok, false);
    authenticatedSourceAdapter.bind(sink());
    assert.equal((await f.invoke(request)).ok, false);
    assert.equal(f.counts().enrollments, 0);
    assert.equal(f.counts().starts, 0);
  } finally { await f.cleanup(); }
});

for (const providerChange of ['remote', 'credential'] as const) {
  test(`activation rejects ${providerChange} provider before enrollment`, async () => {
    const f = await fixture();
    try {
      if (providerChange === 'remote') f.cfg.models!.providers!.closed!.baseUrl = 'https://example.invalid/v1';
      else f.cfg.models!.providers!.closed!.apiKey = 'synthetic-not-used';
      assert.equal((await f.invoke(input())).ok, false);
      assert.equal(f.counts().enrollments, 0);
      assert.equal(f.counts().starts, 0);
    } finally { await f.cleanup(); }
  });
}

test('full registration discards cached predecessor sink and requires a new host bind', async () => {
  authenticatedSourceAdapter.bind(sink());
  const f = await fixture(new Map(), false);
  try {
    assert.equal((await f.invoke(input())).ok, false);
    assert.equal(f.counts().enrollments, 0);
    assert.equal(f.counts().starts, 0);
  } finally { await f.cleanup(); }
});
