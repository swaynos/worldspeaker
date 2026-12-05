import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer, type AddressInfo } from 'node:net';
import { WebSocket } from 'ws';
import { buildChannelInboundEventContext } from 'openclaw/plugin-sdk/channel-inbound';
import { resolveAgentRoute } from 'openclaw/plugin-sdk/routing';
import {
  authenticatedSourceAdapter, createTransportSource, selectAuthenticatedSource,
  prepareAuthenticatedRequest, type SourceEnrollment,
} from '../authenticated-source.js';
import { configureAuthenticatedSource, handlePlayerRequest, worldspeakerChannel } from '../channel.js';
import { readAuthenticatedFrame, readAuthenticatedReport, WorldspeakerTransport } from '../transport.js';
import { DEPLOYMENT } from '../generated/deployment.js';
import {
  authenticateChannelSocket, bounded, channelRequest, channelAcknowledgementFrame,
  channelProgressFrame, channelCancellation, nextChannelFrame,
  CHANNEL_TEST_BINDING, CHANNEL_TEST_ACCOUNT, CHANNEL_TEST_PLAYER_A,
} from './transport-channel-fixture.js';

const verification: SourceEnrollment = {
  version: 2, agentId: CHANNEL_TEST_BINDING.agentId, key: 'test-session',
  channel: 'worldspeaker', accountId: 'default', bindingDigest: 'test-binding',
  receipt: 'test-receipt', generation: 'test-generation', sessionId: 'test-session-id',
};
const deferred = () => {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
};

test('optional source contract refuses absence and structural authority copies', async () => {
  assert.throws(() => selectAuthenticatedSource(verification), /SOURCE-UNAVAILABLE/u);
  assert.throws(() => configureAuthenticatedSource(verification), /SOURCE-UNAVAILABLE/u);
  const cfg = { channels: { worldspeaker: { enabled: true, configFile: '/missing/source-test.json' } } };
  const account = worldspeakerChannel.config.resolveAccount(cfg as never);
  await assert.rejects(worldspeakerChannel.gateway!.startAccount!({
    cfg, account, abortSignal: new AbortController().signal,
  } as never), /SOURCE-UNAVAILABLE/u, 'requested missing capability cannot fall back or read startup files');
  assert.throws(() => createTransportSource({ capability: 'worldspeaker-source-v1' }), /SOURCE-UNAVAILABLE/u);
  assert.throws(() => readAuthenticatedFrame({ kind: 'accepted-worldspeaker-frame' }), /unavailable/u);
  assert.throws(() => readAuthenticatedReport({ kind: 'accepted-worldspeaker-report' }), /unavailable/u);
  await assert.rejects(prepareAuthenticatedRequest(
    { kind: 'worldspeaker-private-request' }, {}, {} as never,
  ), /foreign/u);
  assert.equal((worldspeakerChannel as unknown as {
    authenticatedSourceAdapter: unknown;
  }).authenticatedSourceAdapter, authenticatedSourceAdapter);
});

// Supplemental transport-owner regression. Real host custody/dispatcher tests
// live in the isolated v5 host suite; this instrumented sink is not host evidence.
test('real HMAC transport owns exact frames; private delivery and cancellation cannot publish or downgrade reports', async () => {
  const modelEntered = deferred();
  const releaseModel = deferred();
  const reportsCaptured = deferred();
  const reportsQueued = deferred();
  const frames: string[] = [];
  const reportFrames: string[] = [];
  let current!: () => boolean;
  let preparedContext: unknown;
  let queued = 0;
  let ordinaryReports = 0;
  let publicSends = 0;
  const sink: Parameters<typeof authenticatedSourceAdapter.bind>[0] = {
    async captureEnvelope(receipt, input) {
      assert.equal(receipt.receipt, verification.receipt);
      assert.equal(input.isCurrent(), true);
      assert.deepEqual(JSON.parse(input.frame), input.request);
      current = input.isCurrent;
      frames.push(input.frame);
      return Object.freeze({ kind: 'authenticated-envelope' });
    },
    async prepareEnvelope(_envelope, input) {
      assert.equal(Object.hasOwn(input, 'extra'), false,
        'private preparation must omit caller extra entirely; undefined is forbidden too');
      const context = buildChannelInboundEventContext(input);
      preparedContext = context;
      return Object.freeze({ context });
    },
    async captureServerDispatch(_envelope, frame) {
      reportFrames.push(frame);
      if (reportFrames.length === 2) reportsCaptured.resolve();
      return Object.freeze({ kind: 'server-reported-dispatch' });
    },
    async enqueueServerDispatch() {
      assert.equal(current(), false, 'already-accepted report survives later cancellation');
      if (++queued === 2) reportsQueued.resolve();
      return { enqueued: true, sessionKey: verification.key };
    },
  };
  authenticatedSourceAdapter.bind(sink);
  const selection = selectAuthenticatedSource(verification);
  assert.throws(() => createTransportSource({ ...selection }), /SOURCE-UNAVAILABLE/u);
  const selected = createTransportSource(selection);
  assert.throws(() => selected.capture({ kind: 'accepted-worldspeaker-frame' }), /unavailable/u);
  assert.throws(() => selected.captureReport({ kind: 'accepted-worldspeaker-report' }), /unavailable/u);
  // A new binding must not be borrowed by an already selected transport.
  authenticatedSourceAdapter.bind({
    captureEnvelope: async () => { throw new Error('replacement sink borrowed'); },
    prepareEnvelope: async () => { throw new Error('replacement sink borrowed'); },
    captureServerDispatch: async () => { throw new Error('replacement sink borrowed'); },
    enqueueServerDispatch: async () => { throw new Error('replacement sink borrowed'); },
  });

  const listener = createServer();
  await new Promise<void>((done) => listener.listen(0, '127.0.0.1', done));
  const port = (listener.address() as AddressInfo).port;
  await new Promise<void>((done, fail) => listener.close((error) => error ? fail(error) : done()));
  const secret = Buffer.alloc(32, 7).toString('base64url');
  const runtime = {
    routing: { resolveAgentRoute },
    inbound: {
      ingress: { resolve: async () => ({ ingress: { admission: 'dispatch', decision: 'allow' } }) },
      buildContext: () => { throw new Error('ordinary builder called'); },
    },
    reply: {
      dispatchReplyWithBufferedBlockDispatcher: async (input: {
        ctx: unknown; preparedContext: { context: unknown };
        dispatcherOptions: { deliver: (payload: object, info: { kind: string }) => Promise<unknown> };
      }) => {
        assert.equal(input.ctx, preparedContext);
        assert.equal(input.preparedContext.context, input.ctx);
        modelEntered.resolve();
        await releaseModel.promise;
        for (const kind of ['partial', 'tool', 'final']) {
          assert.deepEqual(await input.dispatcherOptions.deliver({ text: 'private model output' }, { kind }),
            { visibleReplySent: false });
        }
      },
    },
  } as unknown as Parameters<typeof handlePlayerRequest>[2];
  const transport = new WorldspeakerTransport({
    enabled: true, bindHost: '127.0.0.1', port, serverEndpoint: `ws://127.0.0.1:${port}`,
    bearerSecret: secret, deploymentId: DEPLOYMENT.deploymentId, manifestSha256: DEPLOYMENT.manifestSha256,
    configurationHandshakeVersion: 1, configSetSha256: 'a'.repeat(64), binding: CHANNEL_TEST_BINDING,
  }, DEPLOYMENT.hostVersion, DEPLOYMENT.companionVersion,
  (request, sendFinal, live, discovery, ability, source) => handlePlayerRequest(
    {}, CHANNEL_TEST_ACCOUNT, runtime, request, (text) => { publicSends++; return sendFinal(text); },
    live, async () => { ordinaryReports++; }, undefined, discovery, ability, undefined, source,
  ), async () => { ordinaryReports++; }, () => {}, undefined, undefined, selection);
  await transport.start();
  const socket = new WebSocket(`ws://127.0.0.1:${port}`);
  const wire: string[] = [];
  socket.on('message', (data) => wire.push(data.toString()));
  try {
    await authenticateChannelSocket(socket, secret);
    const request = channelRequest(CHANNEL_TEST_PLAYER_A, 'exact captured request');
    const frame = `${JSON.stringify(request, null, 2)}\n`;
    socket.send(frame);
    await bounded(modelEntered.promise, 'private dispatch');
    assert.deepEqual(frames, [frame], 'network whitespace is preserved, not reserialized');
    const ack = JSON.stringify(channelAcknowledgementFrame(request), null, 1);
    const progress = JSON.stringify(channelProgressFrame(request), null, 3);
    socket.send(ack);
    socket.send(progress);
    await bounded(reportsCaptured.promise, 'accepted reports');
    socket.send(JSON.stringify(channelCancellation(request)));
    const heartbeat = nextChannelFrame(socket);
    socket.send(JSON.stringify({ type: 'heartbeat', protocol: DEPLOYMENT.protocol, sequence: 1 }));
    assert.equal((await heartbeat).type, 'heartbeat.ack');
    assert.equal(current(), false);
    releaseModel.resolve();
    await bounded(reportsQueued.promise, 'queued reports after cancellation');
    assert.deepEqual(reportFrames, [ack, progress]);
    assert.equal(transport.sendTextForTarget(`worldspeaker:${CHANNEL_TEST_PLAYER_A}`, 'private'), null);
    assert.equal(publicSends, 0);
    assert.equal(ordinaryReports, 0);
    assert.equal(wire.some((value) => JSON.parse(value).type === 'dialogue.message'), false);
  } finally {
    releaseModel.resolve();
    socket.terminate();
    await transport.close();
  }
});
