import type { BuildChannelInboundEventContextParams } from 'openclaw/plugin-sdk/channel-inbound';
import type { PluginRuntime } from 'openclaw/plugin-sdk/channel-core';
import {
  readAuthenticatedFrame, readAuthenticatedReport,
  type AuthenticatedFrameSnapshot, type AuthenticatedReportSnapshot,
} from './transport.js';

// Structural compatibility with the optional experimental v5 contract. The pinned
// SDK does not export it. These declarations do not grant host authority.
export type SourceEnrollment = Readonly<{
  version: 2; agentId: string; key: string; channel: string; accountId: string;
  bindingDigest: string; receipt: string; generation: string; sessionId: string;
}>;
type Context = ReturnType<PluginRuntime['channel']['inbound']['buildContext']>;
export type PreparedSourceContext = Readonly<{ context: Context }>;
export type PublicSourceModel = Readonly<{ providerId: string; modelId: string }>;
export type PublicDispatchHandoff = Readonly<{
  handoff(output: Readonly<{ requestId: string; invocationId: string; text: string }>): Promise<
    { status: 'written'; messageId: string } | { status: 'not-enqueued' } | { status: 'unknown'; messageId?: string }
  >;
}>;
type Envelope = Readonly<{ kind: 'authenticated-envelope' }>;
type Report = Readonly<{ kind: 'server-reported-dispatch' }>;
type Sink = Readonly<{
  capturePublicEnvelope?: (verification: SourceEnrollment, input: {
    frame: string; request: object; isCurrent: () => boolean; abilityDiscovery: object;
    publication: PublicDispatchHandoff;
  }) => Promise<Envelope>;
  preparePublicEnvelope?: (envelope: Envelope, input: PublicSourceModel) => Promise<PreparedSourceContext>;
  enqueuePublicServerDispatch?: (report: Report) => Promise<{ enqueued: boolean }>;
  captureEnvelope(verification: SourceEnrollment, input: {
    frame: string; request: object; isCurrent: () => boolean; abilityDiscovery: object;
  }): Promise<Envelope>;
  prepareEnvelope(envelope: Envelope, input: BuildChannelInboundEventContextParams): Promise<PreparedSourceContext>;
  captureServerDispatch(envelope: Envelope, frame: string): Promise<Report>;
  enqueueServerDispatch(report: Report): Promise<{ enqueued: boolean; sessionKey: string }>;
}>;

let boundSink: Sink | undefined;
/** New full registration must receive its own host bind; an ESM module cache
 * must not turn a retired predecessor's sink into apparent readiness.
 */
export function clearAuthenticatedSourceBinding(): void { boundSink = undefined; }
/** Host registration owns bind. Do not call the sink until registration has completed. */
export const authenticatedSourceAdapter = Object.freeze({
  protocol: 'worldspeaker-source-v1' as const,
  bind(sink: Sink): void { boundSink = sink; },
});

export type AuthenticatedSourceSelection = Readonly<{ capability: 'worldspeaker-source-v1' }>;
const selections = new WeakMap<object, Readonly<{
  sink: Sink; verification: SourceEnrollment; publicModel?: PublicSourceModel;
}>>();

/** Explicit private-only selection. Provisioning is external; the host verifies the receipt. */
export function selectAuthenticatedSource(verification: SourceEnrollment): AuthenticatedSourceSelection {
  if (!boundSink) throw new Error('WS-COMPAT-AUTHENTICATED-SOURCE-UNAVAILABLE');
  const selection = Object.freeze({ capability: 'worldspeaker-source-v1' as const });
  selections.set(selection, Object.freeze({ sink: boundSink, verification: Object.freeze({ ...verification }) }));
  return selection;
}

/** Explicit v6 public mode. No fallback to the v5 private or legacy dispatcher. */
export function selectPublicAuthenticatedSource(
  verification: SourceEnrollment, model: PublicSourceModel,
): AuthenticatedSourceSelection {
  if (!boundSink || typeof boundSink.capturePublicEnvelope !== 'function' ||
      typeof boundSink.preparePublicEnvelope !== 'function' ||
      typeof boundSink.enqueuePublicServerDispatch !== 'function')
    throw new Error('WS-COMPAT-PUBLIC-AUTHENTICATED-SOURCE-UNAVAILABLE');
  if (!model || typeof model.providerId !== 'string' || !model.providerId ||
      typeof model.modelId !== 'string' || !model.modelId)
    throw new Error('WS-COMPAT-PUBLIC-SOURCE-MODEL-UNAVAILABLE');
  const selection = Object.freeze({ capability: 'worldspeaker-source-v1' as const });
  selections.set(selection, Object.freeze({
    sink: boundSink, verification: Object.freeze({ ...verification }),
    publicModel: Object.freeze({ providerId: model.providerId, modelId: model.modelId }),
  }));
  return selection;
}

export function assertAuthenticatedSourceSelectionCurrent(selection: AuthenticatedSourceSelection): void {
  const selected = selections.get(selection);
  if (!selected || selected.sink !== boundSink)
    throw new Error('WS-COMPAT-AUTHENTICATED-SOURCE-REPLACED');
}

/** Readiness only, not enrollment or publication authority. Retains the exact
 * binding so an await cannot silently borrow a replacement sink.
 */
export function capturePublicSourceReadiness(): () => void {
  const sink = boundSink;
  const check = () => {
    if (!sink || sink !== boundSink || typeof sink.capturePublicEnvelope !== 'function' ||
        typeof sink.preparePublicEnvelope !== 'function' || typeof sink.enqueuePublicServerDispatch !== 'function')
      throw new Error('WS-COMPAT-PUBLIC-AUTHENTICATED-SOURCE-UNAVAILABLE');
  };
  check();
  return check;
}

export type AuthenticatedRequestSource = Readonly<{ kind: 'worldspeaker-private-request' | 'worldspeaker-public-request' }>;
const requests = new WeakMap<object, Readonly<{
  sink: Sink; envelope: Promise<Envelope>; request: object; publicModel?: PublicSourceModel;
}>>();

/** Transport-internal owner: constructed once, never borrows a replacement registration's sink. */
export function createTransportSource(selection: AuthenticatedSourceSelection) {
  const selected = selections.get(selection);
  if (!selected) throw new Error('WS-COMPAT-AUTHENTICATED-SOURCE-UNAVAILABLE');
  const { sink, verification, publicModel } = selected;
  return Object.freeze({
    capture(snapshot: AuthenticatedFrameSnapshot): AuthenticatedRequestSource {
      const { frame, request, isCurrent, abilityDiscovery, publication } = readAuthenticatedFrame(snapshot);
      const handle: AuthenticatedRequestSource = Object.freeze({
        kind: publicModel ? 'worldspeaker-public-request' : 'worldspeaker-private-request',
      });
      const envelope = publicModel
        ? sink.capturePublicEnvelope!(verification, { frame, request, isCurrent, abilityDiscovery, publication })
        : sink.captureEnvelope(verification, { frame, request, isCurrent, abilityDiscovery });
      // Admission may fail before queued request work consumes it.
      void envelope.catch(() => {});
      requests.set(handle, Object.freeze({ sink, envelope, request, ...(publicModel ? { publicModel } : {}) }));
      return handle;
    },
    captureReport(snapshot: AuthenticatedReportSnapshot): Promise<Report> {
      const { source, frame } = readAuthenticatedReport(snapshot);
      const owned = requests.get(source);
      if (!owned || owned.sink !== sink) return Promise.reject(new Error('foreign authenticated request'));
      return owned.envelope.then((envelope) => sink.captureServerDispatch(envelope, frame));
    },
    async enqueueReport(report: Promise<Report>): Promise<void> {
      if (publicModel) {
        const result = await sink.enqueuePublicServerDispatch!(await report);
        if (!result.enqueued) throw new Error('authenticated public report enqueue refused');
        return;
      }
      const result = await sink.enqueueServerDispatch(await report);
      if (!result.enqueued || result.sessionKey !== verification.key)
        throw new Error('authenticated report enqueue refused');
    },
  });
}

export async function prepareAuthenticatedRequest(
  handle: AuthenticatedRequestSource, request: object, input: BuildChannelInboundEventContextParams,
): Promise<PreparedSourceContext> {
  const owned = requests.get(handle);
  if (!owned || owned.request !== request || owned.publicModel) throw new Error('foreign or public authenticated request');
  return owned.sink.prepareEnvelope(await owned.envelope, input);
}

export function isPublicAuthenticatedRequest(handle: AuthenticatedRequestSource, request: object): boolean {
  const owned = requests.get(handle);
  if (!owned || owned.request !== request) throw new Error('foreign authenticated request');
  return owned.publicModel !== undefined;
}

export async function preparePublicAuthenticatedRequest(
  handle: AuthenticatedRequestSource, request: object,
): Promise<PreparedSourceContext> {
  const owned = requests.get(handle);
  if (!owned || owned.request !== request || !owned.publicModel)
    throw new Error('foreign or private authenticated request');
  return owned.sink.preparePublicEnvelope!(await owned.envelope, owned.publicModel);
}
