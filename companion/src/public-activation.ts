import { randomUUID } from 'node:crypto';
import type { OpenClawConfig, OpenClawPluginApi } from 'openclaw/plugin-sdk/channel-core';
import {
  capturePublicSourceReadiness, clearAuthenticatedSourceBinding,
  type PublicSourceModel, type SourceEnrollment,
} from './authenticated-source.js';
import { derivePublicActivationTarget, requirePublicActivation } from './channel.js';

type EnrollmentRuntime = {
  admitCreateOnly?: (input: Omit<SourceEnrollment, 'receipt' | 'generation' | 'sessionId'> &
    { idempotencyKey: string }) => Promise<{ receipt: string; generation: string; sessionId: string }>;
  verifyEnrollment?: (input: SourceEnrollment) => Promise<boolean>;
};
type Outcome = Readonly<{ operationId: string; status: 'listening'; sessionKey: string }>;
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;

function validateModel(cfg: OpenClawConfig, model: PublicSourceModel): void {
  const provider = cfg.models?.providers?.[model.providerId];
  const selected = provider?.models.find((entry) => entry.id === model.modelId);
  if (!provider || !selected || provider.api !== 'openai-completions' ||
      provider.apiKey || provider.headers || selected.headers || selected.compat)
    throw new Error('WS-COMPAT-PUBLIC-MODEL-UNSUPPORTED');
  const endpoint = new URL(provider.baseUrl);
  if (endpoint.protocol !== 'http:' || !['127.0.0.1', '[::1]'].includes(endpoint.hostname) ||
      endpoint.username || endpoint.password || endpoint.search || endpoint.hash)
    throw new Error('WS-COMPAT-PUBLIC-MODEL-UNSUPPORTED');
}

/** Same-plugin, host-authorized operation. Neither receipt nor routing/config
 * paths are accepted from RPC input. A registration gets one exact operation;
 * its settled failure/unknown is never automatically replayed.
 */
export function registerPublicActivation(api: OpenClawPluginApi): void {
  if (api.registrationMode !== 'full') return;
  clearAuthenticatedSourceBinding();
  const owner = requirePublicActivation();
  const lifetime = randomUUID();
  let operation: { fingerprint: string; promise: Promise<Outcome> } | undefined;
  let revalidate: (() => Promise<void>) | undefined;
  api.lifecycle.onDispose?.(() => owner.retire());
  api.registerGatewayMethod('worldspeaker.public.activate', async (call) => {
    const { params, respond } = call;
    const stopOwnedChannel = async () => {
      // Host stops are account-wide. A retired operation must not stop the
      // successor; keep the ownership check and stop invocation synchronous.
      try { owner.assertCurrent(); } catch { return; }
      owner.stop();
      await call.context.stopChannel('worldspeaker', 'default');
    };
    try {
      const assertCaller = () => {
        owner.assertCurrent();
        if (api.lifecycle.signal?.aborted || call.signal?.aborted ||
            call.hasCurrentClientAuthority?.() !== true ||
            call.client?.connect.role !== 'operator' ||
            !call.client.connect.scopes?.includes('operator.admin'))
          throw new Error('WS-COMPAT-ACTIVATION-AUTHORITY-UNAVAILABLE');
      };
      assertCaller();
      if (Object.keys(params).sort().join(',') !== 'modelId,operationId,providerId' ||
          typeof params.operationId !== 'string' || !ID.test(params.operationId) ||
          typeof params.providerId !== 'string' || !params.providerId || params.providerId.length > 128 ||
          typeof params.modelId !== 'string' || !params.modelId || params.modelId.length > 256)
        throw new Error('WS-COMPAT-ACTIVATION-INPUT-INVALID');
      const input = Object.freeze({
        operationId: params.operationId, providerId: params.providerId, modelId: params.modelId,
      });
      const fingerprint = JSON.stringify(input);
      if (operation && operation.fingerprint !== fingerprint)
        throw new Error('WS-COMPAT-ACTIVATION-OPERATION-CONFLICT');
      if (!operation) {
        if (owner.isRunning()) throw new Error('WS-COMPAT-ACTIVATION-ACCOUNT-RUNNING');
        const promise = (async (): Promise<Outcome> => {
          assertCaller();
          if (owner.isRunning()) throw new Error('WS-COMPAT-ACTIVATION-ACCOUNT-RUNNING');
          const cfg = api.runtime.config.current() as OpenClawConfig;
          const configIdentity = JSON.stringify(cfg);
          const runtime = api.runtime.channel; // Actual registered resolver performs synchronous bind.
          const assertBinding = capturePublicSourceReadiness();
          const session = api.runtime.agent.session as unknown as EnrollmentRuntime;
          if (typeof session.admitCreateOnly !== 'function' || typeof session.verifyEnrollment !== 'function')
            throw new Error('WS-COMPAT-ENROLLMENT-API-UNAVAILABLE');
          const assertCurrent = () => {
            assertCaller();
            assertBinding();
            if (JSON.stringify(api.runtime.config.current()) !== configIdentity)
              throw new Error('WS-COMPAT-ACTIVATION-CONFIG-CHANGED');
          };
          validateModel(cfg, input);
          const target = await derivePublicActivationTarget(cfg, runtime, input);
          assertCurrent();
          await call.context.stopChannel('worldspeaker', 'default');
          assertCurrent();
          if (owner.isRunning()) throw new Error('WS-COMPAT-ACTIVATION-ACCOUNT-RUNNING');
          const admission = {
            version: 2 as const, agentId: target.agentId, key: target.sessionKey,
            channel: 'worldspeaker', accountId: 'default', bindingDigest: target.bindingDigest,
            // New process/registration cannot resume/adopt a prior enrollment.
            idempotencyKey: `worldspeaker-public:${lifetime}:${input.operationId}`,
          };
          const enrolled = await session.admitCreateOnly(admission);
          assertCurrent();
          const verification: SourceEnrollment = Object.freeze({
            version: 2, agentId: admission.agentId, key: admission.key, channel: admission.channel,
            accountId: admission.accountId, bindingDigest: admission.bindingDigest,
            receipt: enrolled.receipt, generation: enrolled.generation, sessionId: enrolled.sessionId,
          });
          if (!await session.verifyEnrollment(verification))
            throw new Error('WS-COMPAT-ACTIVATION-ENROLLMENT-STALE');
          assertCurrent();
          const rechecked = await derivePublicActivationTarget(cfg, runtime, input);
          assertCurrent();
          if (JSON.stringify(rechecked) !== JSON.stringify(target))
            throw new Error('WS-COMPAT-ACTIVATION-CONFIG-CHANGED');
          revalidate = async () => {
            owner.assertCurrent();
            assertBinding();
            if (api.lifecycle.signal?.aborted || JSON.stringify(api.runtime.config.current()) !== configIdentity ||
                !owner.isRunning() || !await session.verifyEnrollment!(verification))
              throw new Error('WS-COMPAT-ACTIVATION-RETAINED-STATE-STALE');
            const fresh = await derivePublicActivationTarget(cfg, runtime, input);
            owner.assertCurrent();
            assertBinding();
            if (JSON.stringify(fresh) !== JSON.stringify(target) ||
                JSON.stringify(api.runtime.config.current()) !== configIdentity)
              throw new Error('WS-COMPAT-ACTIVATION-CONFIG-CHANGED');
          };
          const ready = owner.arm(verification, input, target, assertCurrent);
          const outcomes = await call.context.startChannel('worldspeaker', 'default', { manual: true });
          assertCurrent();
          if (outcomes.get('default')?.status !== 'handed-off')
            throw new Error('WS-COMPAT-ACTIVATION-START-REFUSED');
          let timer: ReturnType<typeof setTimeout> | undefined;
          try {
            await Promise.race([ready, new Promise<never>((_resolve, reject) => {
              timer = setTimeout(() => reject(new Error('WS-COMPAT-ACTIVATION-START-UNKNOWN')), 15_000);
            })]);
          } finally { if (timer) clearTimeout(timer); }
          assertCurrent();
          return Object.freeze({ operationId: input.operationId, status: 'listening', sessionKey: target.sessionKey });
        })().catch(async (error: unknown) => {
          await stopOwnedChannel();
          throw error;
        });
        operation = { fingerprint, promise };
      }
      const result = await operation.promise;
      assertCaller();
      try { await revalidate!(); } catch (error) {
        await stopOwnedChannel();
        throw error;
      }
      assertCaller();
      respond(true, result);
    } catch (error) {
      // No config paths, credentials, enrollment receipts or host exception text
      // cross this boundary. The operation remains retained, including failure.
      respond(false, undefined, {
        code: 'UNAVAILABLE',
        message: error instanceof Error && /^WS-COMPAT-[A-Z0-9-]+$/u.test(error.message)
          ? error.message
          : error !== null && typeof error === 'object' && 'code' in error && error.code === 'SESSION_EXISTS'
            ? 'WS-COMPAT-ENROLLMENT-SESSION-EXISTS'
            : 'WS-COMPAT-PUBLIC-ACTIVATION-FAILED',
      });
    }
  }, { scope: 'operator.admin' });
}
