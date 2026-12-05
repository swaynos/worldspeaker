import { validateLocalAbilityDecisionBytes } from './ability-validation.js';

export type DeliveryStatus = 'unavailable' | 'invalid' | 'ineligible' | 'capacity' |
  'duplicate' | 'conflict' | 'submitted' | 'confirmed_handoff' | 'unknown_handoff';
type Receipt = 'confirmed_handoff' | 'unknown_handoff';
type Entry = { bytes: Uint8Array; status: DeliveryStatus; charge: number; pending: boolean };
type Owner = {
  current: () => boolean;
  deadline: number;
  entries: Map<string, Entry>;
  cancelled: boolean;
};

/** Deliberately disconnected from transport: no production private-context adapter exists. */
export function productionAbilityDelivery(): DeliveryStatus { return 'unavailable'; }

/**
 * Synthetic local-decision accounting only. Handles issued here have no transport authority.
 * No authoritative result payloads or model context injection are supported.
 */
export function createIsolatedDeliveryTracker(options: {
  now: () => number;
  sink: (bytes: Uint8Array) => Promise<Receipt>;
  byteLimit?: number;
}) {
  const limit = options.byteLimit ?? 3 * 1024 * 1024;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 3 * 1024 * 1024)
    throw new Error('invalid isolated delivery budget');
  const owners = new Map<object, Owner>();
  let retainedBytes = 0;
  function eligible(handle: object, owner: Owner): boolean {
    try {
      const now = options.now();
      return owners.get(handle) === owner && !owner.cancelled && Number.isSafeInteger(now) && now >= 0 &&
        now < owner.deadline && owner.current();
    } catch { return false; }
  }
  function releaseCancelled(handle: object, owner: Owner): void {
    if (!owner.cancelled || [...owner.entries.values()].some(entry => entry.pending)) return;
    if (!owners.delete(handle)) return;
    for (const entry of owner.entries.values()) retainedBytes -= entry.charge;
  }
  return {
    register(current: () => boolean, deadline: number): object | null {
      if (owners.size >= 17 || !Number.isSafeInteger(deadline) || deadline < 0) return null;
      const handle = Object.freeze({});
      owners.set(handle, { current, deadline, entries: new Map(), cancelled: false });
      return handle;
    },
    cancel(handle: object): void {
      const owner = owners.get(handle);
      if (!owner) return;
      owner.cancelled = true; // unresolved work remains charged, even after cancellation
      for (const entry of owner.entries.values()) {
        if (entry.status === 'submitted') entry.status = 'unknown_handoff';
      }
      releaseCancelled(handle, owner);
    },
    submit(handle: object, operation: string, transition: number, input: Uint8Array): DeliveryStatus {
      const owner = owners.get(handle);
      if (!owner || !eligible(handle, owner)) return 'ineligible';
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(operation) ||
          !Number.isSafeInteger(transition) || transition < 0 ||
          !(input instanceof Uint8Array) || input.byteLength > 4096) return 'invalid';
      const bytes = Uint8Array.from(input);
      if (!validateLocalAbilityDecisionBytes(bytes)) return 'invalid';
      const key = `${operation}:${transition}`;
      const prior = owner.entries.get(key);
      if (prior) return prior.bytes.length === bytes.length &&
        prior.bytes.every((byte, index) => byte === bytes[index]) ? 'duplicate' : 'conflict';
      const charge = bytes.length + 1024;
      if (owner.entries.size >= 32 || charge > limit - retainedBytes) return 'capacity';
      if (!eligible(handle, owner)) return 'ineligible';
      const entry: Entry = { bytes, charge, status: 'submitted', pending: true };
      owner.entries.set(key, entry);
      retainedBytes += charge;
      try {
        // No retry on throw or rejection: the receiver may already have accepted.
        const pending = options.sink(Uint8Array.from(bytes));
        Promise.resolve(pending).then(receipt => {
          entry.pending = false;
          if (entry.status === 'submitted')
            entry.status = receipt === 'confirmed_handoff' && eligible(handle, owner)
              ? 'confirmed_handoff' : 'unknown_handoff';
          releaseCancelled(handle, owner);
        }, () => {
          entry.pending = false;
          entry.status = 'unknown_handoff';
          releaseCancelled(handle, owner);
        });
      } catch { entry.pending = false; entry.status = 'unknown_handoff'; }
      return entry.status;
    },
    status(handle: object, operation: string, transition: number): DeliveryStatus {
      const owner = owners.get(handle);
      if (!owner || owner.cancelled) return 'ineligible';
      const entry = owner.entries.get(`${operation}:${transition}`);
      if (!entry) return 'invalid';
      if (entry.status === 'submitted' && !eligible(handle, owner)) entry.status = 'unknown_handoff';
      return entry.status;
    },
    retainedBytes: () => retainedBytes,
    retainedOwners: () => owners.size,
  };
}
