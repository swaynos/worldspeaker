import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { WebSocket } from 'ws';
import { resolveAgentRoute } from 'openclaw/plugin-sdk/routing';
import {
  authenticatedSourceAdapter, selectPublicAuthenticatedSource,
  type SourceEnrollment, type PublicDispatchHandoff, type PreparedSourceContext,
} from '../authenticated-source.js';
import { handlePlayerRequest } from '../channel.js';
import { WorldspeakerTransport } from '../transport.js';
import { DEPLOYMENT } from '../generated/deployment.js';
import { validateDialogueRequest, validateDialogueAcknowledgement, validateDialogueProgress } from '../protocol.js';
import {
  authenticateChannelSocket, bounded, channelCancellation, nextChannelFrame,
  CHANNEL_TEST_ACCOUNT, CHANNEL_TEST_BINDING,
} from './transport-channel-fixture.js';

const wire = (name: string) => readFileSync(`src/test/fixtures/java-public/${name}.json`, 'utf8');
const verification: SourceEnrollment = {
  version: 2, agentId: CHANNEL_TEST_BINDING.agentId, key: 'public-test-session',
  channel: 'worldspeaker', accountId: 'default', bindingDigest: 'test-binding',
  receipt: 'host-test-receipt', generation: 'host-test-generation', sessionId: 'host-test-session',
};
const model = { providerId: 'offline-test', modelId: 'offline-test-model' };
const deferred = () => {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
};

test('Java constructor corpus validates without normalization and exposes v6 canonical JSON incompatibility', () => {
  for (const name of ['request', 'request-next', 'request-ascii', 'request-decimal-stress', 'request-exponent-stress']) {
    validateDialogueRequest(JSON.parse(wire(name)), CHANNEL_TEST_BINDING);
  }
  const request = validateDialogueRequest(JSON.parse(wire('request')), CHANNEL_TEST_BINDING);
  validateDialogueAcknowledgement(JSON.parse(wire('ack')));
  validateDialogueProgress(JSON.parse(wire('progress')), request);
  assert.match(wire('request'), /\\u2028/u);
  assert.notEqual(JSON.stringify(JSON.parse(wire('request'))), wire('request'));
  assert.notEqual(JSON.stringify(JSON.parse(wire('request-decimal-stress'))), wire('request-decimal-stress'));
  assert.notEqual(JSON.stringify(JSON.parse(wire('request-exponent-stress'))), wire('request-exponent-stress'));
  assert.equal(JSON.stringify(JSON.parse(wire('request-ascii'))), wire('request-ascii'));
});

test('public selection refuses missing v6 methods instead of using a bound private sink', () => {
  assert.throws(() => selectPublicAuthenticatedSource(verification, model), /PUBLIC-AUTHENTICATED-SOURCE-UNAVAILABLE/u);
  authenticatedSourceAdapter.bind({
    captureEnvelope: async () => { throw new Error('private capture forbidden'); },
    prepareEnvelope: async () => { throw new Error('private prepare forbidden'); },
    captureServerDispatch: async () => { throw new Error('unexpected report'); },
    enqueueServerDispatch: async () => { throw new Error('private enqueue forbidden'); },
  });
  assert.throws(() => selectPublicAuthenticatedSource(verification, model), /PUBLIC-AUTHENTICATED-SOURCE-UNAVAILABLE/u);
});

// Instrumented sink tests supplement (and do not replace) real-host HTTP provider,
// enrollment, sealed-reservation and generation qualification in the host suite.
for (const outcome of ['written', 'unknown', 'cancelled', 'wrong-identity', 'unsafe-text'] as const) {
  test(`public transport exact Java frames: ${outcome}, callback settlement and zero replay`, async () => {
    const entered = deferred();
    const release = deferred();
    const handlerDone = deferred();
    const capturedReports = deferred();
    const queuedReports = deferred();
    const writeCallback = deferred();
    const releaseWrite = deferred();
    let handoff!: PublicDispatchHandoff;
    let result: Awaited<ReturnType<PublicDispatchHandoff['handoff']>> | undefined;
    let finalAttempts = 0;
    let ordinarySends = 0;
    let reports = 0;
    const receivedReports: string[] = [];
    const request = validateDialogueRequest(JSON.parse(wire('request')), CHANNEL_TEST_BINDING);
    const sink: Parameters<typeof authenticatedSourceAdapter.bind>[0] = {
      captureEnvelope: async () => { throw new Error('private capture fallback'); },
      prepareEnvelope: async () => { throw new Error('private prepare fallback'); },
      enqueueServerDispatch: async () => { throw new Error('private report fallback'); },
      async capturePublicEnvelope(receipt, input) {
        assert.deepEqual(receipt, verification);
        assert.equal(input.frame, wire('request'), 'exact Java wire bytes reach the host');
        assert.deepEqual(input.request, request);
        assert.equal(input.isCurrent(), true);
        handoff = input.publication;
        return { kind: 'authenticated-envelope' };
      },
      async preparePublicEnvelope(_envelope, options) {
        assert.deepEqual(options, model);
        return { context: Object.freeze({ SessionKey: verification.key }) as PreparedSourceContext['context'] };
      },
      async captureServerDispatch(_envelope, frame) {
        receivedReports.push(frame);
        if (receivedReports.length === 2) capturedReports.resolve();
        return { kind: 'server-reported-dispatch' };
      },
      async enqueuePublicServerDispatch() {
        if (++reports === 2) queuedReports.resolve();
        return { enqueued: true };
      },
    };
    authenticatedSourceAdapter.bind(sink);
    const selection = selectPublicAuthenticatedSource(verification, model);
    const runtime = {
      routing: { resolveAgentRoute },
      inbound: {
        ingress: { resolve: async () => { throw new Error('generic trusted ingress must not be used by public source'); } },
        buildContext: () => { throw new Error('ordinary context builder'); },
      },
      reply: {
        dispatchReplyWithBufferedBlockDispatcher: async (input: {
          ctx: unknown; preparedPublicContext: { context: unknown };
        }) => {
          assert.deepEqual(Object.keys(input).sort(), ['cfg', 'ctx', 'dispatcherOptions', 'preparedPublicContext']);
          assert.equal(input.ctx, input.preparedPublicContext.context);
          entered.resolve();
          await release.promise;
          const output = {
            requestId: outcome === 'wrong-identity' ? 'wrong-request' : request.requestId,
            invocationId: request.invocationId,
            text: outcome === 'unsafe-text' ? 'line\nbreak' : 'Exact sealed Café reply.',
          };
          result = await handoff.handoff(output);
          assert.deepEqual(await handoff.handoff(output), { status: 'not-enqueued' }, 'no second attempt');
        },
      },
    } as unknown as Parameters<typeof handlePlayerRequest>[2];
    const listener = createServer();
    await new Promise<void>((done) => listener.listen(0, '127.0.0.1', done));
    const port = (listener.address() as AddressInfo).port;
    await new Promise<void>((done, fail) => listener.close((error) => error ? fail(error) : done()));
    const secret = Buffer.alloc(32, 8).toString('base64url');
    const transport = new WorldspeakerTransport({
      enabled: true, bindHost: '127.0.0.1', port, serverEndpoint: `ws://127.0.0.1:${port}`,
      bearerSecret: secret, deploymentId: DEPLOYMENT.deploymentId, manifestSha256: DEPLOYMENT.manifestSha256,
      configurationHandshakeVersion: 1, configSetSha256: 'a'.repeat(64), binding: CHANNEL_TEST_BINDING,
    }, DEPLOYMENT.hostVersion, DEPLOYMENT.companionVersion,
    async (request, sendFinal, live, discovery, ability, source) => {
      assert.equal(sendFinal('unsealed generic bypass'), null);
      try {
        await handlePlayerRequest({}, CHANNEL_TEST_ACCOUNT, runtime, request, () => { ordinarySends++; return null; },
          live, async () => { throw new Error('ordinary report updater'); }, undefined, discovery, ability, undefined, source);
      } finally { handlerDone.resolve(); }
    }, async () => { throw new Error('ordinary report fallback'); }, () => {}, undefined, undefined, selection);

    // Observe/delay the REAL ws write completion, not just send() returning.
    const originalSend = WebSocket.prototype.send;
    WebSocket.prototype.send = function (this: WebSocket, ...args: Parameters<WebSocket['send']>) {
      const text = args[0]?.toString();
      if (typeof text === 'string' && text.includes('"type":"dialogue.message"')) {
        finalAttempts++;
        const callback = args[2]!;
        return originalSend.call(this, args[0], args[1], (error) => {
          writeCallback.resolve();
          void releaseWrite.promise.then(() => callback(outcome === 'unknown' ? new Error('injected uncertain completion') : error));
        });
      }
      return originalSend.apply(this, args);
    } as typeof originalSend;
    await transport.start();
    const socket = new WebSocket(`ws://127.0.0.1:${port}`);
    const messages: Record<string, unknown>[] = [];
    socket.on('message', (data) => messages.push(JSON.parse(data.toString()) as Record<string, unknown>));
    try {
      await authenticateChannelSocket(socket, secret);
      socket.send(wire('request'));
      await bounded(entered.promise, 'public preparation');
      socket.send(wire('ack'));
      socket.send(wire('progress'));
      await bounded(capturedReports.promise, 'Java server report capture');
      if (outcome === 'cancelled') {
        socket.send(JSON.stringify(channelCancellation(request)));
        const heartbeat = nextChannelFrame(socket);
        socket.send(JSON.stringify({ type: 'heartbeat', protocol: DEPLOYMENT.protocol, sequence: 1 }));
        assert.equal((await heartbeat).type, 'heartbeat.ack');
      }
      release.resolve();
      if (outcome === 'written' || outcome === 'unknown') {
        await bounded(writeCallback.promise, 'actual ws write callback');
        assert.equal(result, undefined, 'handoff cannot report written before callback settlement');
        releaseWrite.resolve();
      }
      await bounded(handlerDone.promise, 'public handler settlement');
      await bounded(queuedReports.promise, 'typed public report queue');
      assert.deepEqual(receivedReports, [wire('ack'), wire('progress')]);
      assert.equal(ordinarySends, 0);
      assert.equal(transport.sendTextForTarget(`worldspeaker:${request.event.playerId}`, 'bypass'), null);
      assert.equal(finalAttempts, outcome === 'written' || outcome === 'unknown' ? 1 : 0);
      assert.equal(result?.status, outcome === 'written' ? 'written' : outcome === 'unknown' ? 'unknown' : 'not-enqueued');
      const answers = messages.filter((message) => message.type === 'dialogue.message');
      if (answers.length) {
        assert.equal(answers.length, 1);
        assert.equal(answers[0]!.text, 'Exact sealed Café reply.');
        assert.equal(answers[0]!.requestId, request.requestId);
        assert.equal(answers[0]!.invocationId, request.invocationId);
      }
    } finally {
      release.resolve();
      releaseWrite.resolve();
      WebSocket.prototype.send = originalSend;
      socket.terminate();
      await transport.close();
    }
  });
}
