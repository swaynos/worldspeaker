import assert from 'node:assert/strict';
import test from 'node:test';
import { createIsolatedDeliveryTracker, productionAbilityDelivery } from '../ability-delivery.js';

const operation = '00000000-0000-4000-8000-000000000001';
const payload = (reason = 'invalid_input') => new TextEncoder().encode(JSON.stringify({
  kind: 'local_validation_decision', status: 'rejected', reasonCode: reason, retryAfterMs: null,
}));

test('isolated delivery binds owners and deduplicates pending bytes without receiver mutation', async () => {
  let finish!: (value: 'confirmed_handoff') => void;
  let sends = 0;
  const tracker = createIsolatedDeliveryTracker({ now: () => 10, sink: bytes => {
    sends++;
    bytes[0] = 0;
    return new Promise(resolve => { finish = resolve; });
  } });
  const handle = tracker.register(() => true, 20)!;
  assert.equal(productionAbilityDelivery(), 'unavailable');
  assert.equal(tracker.submit({}, operation, 0, payload()), 'ineligible');
  const foreign = createIsolatedDeliveryTracker({ now: () => 10, sink: async () => 'confirmed_handoff' });
  assert.equal(foreign.submit(handle, operation, 0, payload()), 'ineligible');
  assert.equal(tracker.submit(handle, operation, 0, payload()), 'submitted');
  assert.equal(tracker.submit(handle, operation, 0, payload()), 'duplicate');
  assert.equal(tracker.submit(handle, operation, 0, payload('permission_denied')), 'conflict');
  finish('confirmed_handoff');
  await Promise.resolve();
  assert.equal(tracker.status(handle, operation, 0), 'confirmed_handoff');
  assert.equal(sends, 1);
  tracker.cancel(handle);
  assert.equal(tracker.retainedBytes(), 0);
  assert.equal(tracker.submit(handle, operation, 0, payload()), 'ineligible');
});

test('expiry, revocation, cancellation and failed completion never regain certainty', async () => {
  for (const failure of ['expiry', 'revocation', 'cancel', 'reject', 'unknown', 'throw']) {
    let now = 10;
    let current = true;
    let finish!: (value: 'confirmed_handoff' | 'unknown_handoff') => void;
    let reject!: (reason: Error) => void;
    let sends = 0;
    const tracker = createIsolatedDeliveryTracker({ now: () => now, sink: () => {
      sends++;
      if (failure === 'throw') throw new Error('uncertain acceptance');
      return new Promise((resolve, fail) => { finish = resolve; reject = fail; });
    } });
    const handle = tracker.register(() => current, 20)!;
    tracker.submit(handle, operation, 0, payload());
    if (failure === 'expiry') now = 20;
    if (failure === 'revocation') current = false;
    if (failure === 'cancel') tracker.cancel(handle);
    if (failure === 'reject') reject(new Error('uncertain'));
    if (failure === 'unknown') finish('unknown_handoff');
    await Promise.resolve();
    assert.equal(tracker.status(handle, operation, 0),
      failure === 'cancel' ? 'ineligible' : 'unknown_handoff', failure);
    current = true;
    if (failure !== 'throw') finish('confirmed_handoff');
    await Promise.resolve();
    assert.equal(tracker.status(handle, operation, 0),
      failure === 'cancel' ? 'ineligible' : 'unknown_handoff', failure);
    assert.equal(sends, 1);
    tracker.cancel(handle);
    assert.equal(tracker.retainedBytes(), 0);
  }
});

test('record, owner and byte bounds refuse without evicting deduplication evidence', () => {
  const tracker = createIsolatedDeliveryTracker({ now: () => 1, sink: () => new Promise(() => {}) });
  const handle = tracker.register(() => true, 20)!;
  for (let i = 0; i < 32; i++)
    assert.equal(tracker.submit(handle, operation, i, payload()), 'submitted');
  const retained = tracker.retainedBytes();
  assert.equal(tracker.submit(handle, operation, 32, payload()), 'capacity');
  assert.equal(tracker.submit(handle, operation, 0, payload()), 'duplicate');
  assert.equal(tracker.retainedBytes(), retained);
  for (let i = 1; i < 17; i++) assert.ok(tracker.register(() => true, 20));
  assert.equal(tracker.register(() => true, 20), null);
  tracker.cancel(handle);
  assert.equal(tracker.register(() => true, 20), null, 'unsettled cancelled work retains capacity');
  assert.equal(tracker.retainedBytes(), retained);
  const bytes = createIsolatedDeliveryTracker({
    now: () => 1, byteLimit: payload().length + 1024, sink: () => new Promise(() => {}),
  });
  const bounded = bytes.register(() => true, 20)!;
  assert.equal(bytes.submit(bounded, operation, 0, payload()), 'submitted');
  assert.equal(bytes.submit(bounded, operation, 1, payload()), 'capacity');
  assert.equal(bytes.retainedBytes(), payload().length + 1024);
});

test('invalid payloads and final pre-send expiry cannot consume capacity or call sink', () => {
  let now = 1;
  let checks = 0;
  const tracker = createIsolatedDeliveryTracker({
    now: () => now, sink: () => { assert.fail('must not send'); },
  });
  const handle = tracker.register(() => ++checks < 2, 20)!;
  assert.equal(tracker.submit(handle, operation, 0, payload()), 'ineligible');
  assert.equal(tracker.retainedBytes(), 0);
  const other = tracker.register(() => true, 20)!;
  assert.equal(tracker.submit(other, operation, 0, new Uint8Array(4097)), 'invalid');
  assert.equal(tracker.submit(other, operation, 0, new TextEncoder().encode('{}')), 'invalid');
  now = 20;
  assert.equal(tracker.submit(other, operation, 0, payload()), 'ineligible');
  assert.equal(tracker.retainedBytes(), 0);
});
