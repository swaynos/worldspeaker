package org.worldspeaker.bootstrap;

import org.worldspeaker.ability.AbilityCatalogue;
import org.worldspeaker.ability.LocalAbilityDecisionCodec;
import org.worldspeaker.ability.AbilityResultValidator;

import java.util.Arrays;
import java.util.HashMap;
import java.util.IdentityHashMap;
import java.util.Map;
import java.util.Objects;
import java.util.UUID;
import java.util.function.LongSupplier;
import java.util.function.BooleanSupplier;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CompletionStage;

/**
 * Owner-local delivery accounting. Production has no sink and retains no send queue.
 * An isolated sink is test evidence only, never an OpenClaw private-context mechanism.
 * This first adapter accepts local decisions only; authoritative result delivery stays unavailable.
 */
final class AbilityResultDelivery {
    static final int MAX_OWNERS = 17;
    static final int MAX_RECORDS = 32;
    static final int MAX_BYTES = 3 * 1024 * 1024;
    private static final int RECORD_OVERHEAD = 1024;

    enum Disposition { NOT_ATTEMPTED, SUBMITTED, CONFIRMED_HANDOFF, FAILED_BEFORE_HANDOFF, UNKNOWN_HANDOFF }
    enum Result { UNAVAILABLE, INVALID, INELIGIBLE, CAPACITY, DUPLICATE, CONFLICT, SUBMITTED, CONFIRMED_HANDOFF, UNKNOWN_HANDOFF }
    enum Receipt { CONFIRMED_HANDOFF, UNKNOWN_HANDOFF }
    interface IsolatedSink { Receipt handoff(byte[] bytes); }
    interface IsolatedAsyncSink { CompletionStage<Receipt> handoff(byte[] bytes); }

    private final AbilityRequestAuthority.Owner owner;
    private final LongSupplier clock;
    private final IsolatedAsyncSink sink;
    private final int byteLimit;
    private final Map<AbilityRequestAuthority.Handle, RequestRecords> requests = new IdentityHashMap<>();
    private int retainedBytes;

    AbilityResultDelivery(AbilityRequestAuthority.Owner owner, LongSupplier clock) {
        this(owner, clock, null, MAX_BYTES);
    }

    static AbilityResultDelivery isolatedForTesting(AbilityRequestAuthority.IsolatedOwner owner,
                                                    LongSupplier clock, IsolatedSink sink, int byteLimit) {
        if (owner == null || !owner.isIsolatedForTesting() || sink == null ||
                byteLimit < 1 || byteLimit > MAX_BYTES) throw new IllegalArgumentException("invalid isolated delivery");
        return new AbilityResultDelivery(owner, clock,
                bytes -> CompletableFuture.completedFuture(sink.handoff(bytes)), byteLimit);
    }

    static AbilityResultDelivery isolatedAsyncForTesting(AbilityRequestAuthority.IsolatedOwner owner,
                                                         LongSupplier clock, IsolatedAsyncSink sink) {
        if (owner == null || !owner.isIsolatedForTesting() || sink == null)
            throw new IllegalArgumentException("invalid isolated async delivery");
        return new AbilityResultDelivery(owner, clock, sink, MAX_BYTES);
    }

    private AbilityResultDelivery(AbilityRequestAuthority.Owner owner, LongSupplier clock,
                                  IsolatedAsyncSink sink, int byteLimit) {
        this.owner = Objects.requireNonNull(owner);
        this.clock = Objects.requireNonNull(clock);
        this.sink = sink;
        this.byteLimit = byteLimit;
    }

    synchronized Result deliver(AbilityRequestAuthority.Handle handle,
                                AbilityRequestAuthority.ExpectedContext expected, UUID operationId,
                                long transition, long deadlineNanos, byte[] encodedDecision) {
        return deliverChecked(handle, expected, operationId, transition, deadlineNanos,
                encodedDecision, () -> true, false);
    }

    /**
     * Synthetic WORLD/identity evidence for isolated tests only. No production factory exists.
     * Epoch milliseconds and local monotonic time are supplied separately, never subtracted.
     */
    final class IsolatedResultContext {
        private final AbilityRequestAuthority.Handle handle;
        private final AbilityRequestAuthority.ExpectedContext expected;
        private final UUID server, world, character, target;
        private final long policyRevision;
        private final long observedEpochMillis, observedLocalNanos;
        private final BooleanSupplier currentAccessAndFacts;
        private IsolatedResultContext(AbilityRequestAuthority.Handle handle,
                                      AbilityRequestAuthority.ExpectedContext expected,
                                      UUID server, UUID world, UUID character, UUID target,
                                      long observedEpochMillis, long observedLocalNanos,
                                      BooleanSupplier currentAccessAndFacts, long policyRevision) {
            this.handle = handle;
            this.expected = expected;
            this.server = server;
            this.world = world;
            this.character = character;
            this.target = target;
            this.policyRevision = policyRevision;
            this.observedEpochMillis = observedEpochMillis;
            this.observedLocalNanos = observedLocalNanos;
            this.currentAccessAndFacts = currentAccessAndFacts;
        }
        private AbilityResultDelivery tracker() { return AbilityResultDelivery.this; }
    }

    synchronized IsolatedResultContext captureResultContextForTesting(
            AbilityRequestAuthority.Handle handle, AbilityRequestAuthority.ExpectedContext expected,
            UUID server, UUID world, UUID character, UUID target, long observedEpochMillis, long observedLocalNanos,
            BooleanSupplier currentAccessAndFacts) {
        if (sink == null || !owner.isIsolatedForTesting() || !owner.ownsCurrent(handle, expected) ||
                server == null || world == null || character == null || target == null || observedEpochMillis < 0 ||
                observedEpochMillis > 9_007_199_254_740_991L || currentAccessAndFacts == null) return null;
        var snapshot = AbilityRequestAuthority.currentSnapshot(handle, expected);
        if (snapshot == null) return null;
        return new IsolatedResultContext(handle, expected, server, world, character, target,
                observedEpochMillis, observedLocalNanos, currentAccessAndFacts, snapshot.policyRevision());
    }

    /** Production result delivery remains unavailable, including for structurally valid results. */
    synchronized Result deliverResult(AbilityRequestAuthority.Handle handle,
                                      AbilityRequestAuthority.ExpectedContext expected, long transition,
                                      long deadlineNanos, byte[] bytes, IsolatedResultContext context) {
        if (!eligible(handle, expected, deadlineNanos)) return Result.INELIGIBLE;
        if (sink == null) return Result.UNAVAILABLE;
        if (context == null || context.tracker() != this || context.handle != handle ||
                !context.expected.equals(expected)) return Result.INELIGIBLE;
        if (bytes == null || bytes.length > AbilityCatalogue.MAX_RESULT_BYTES) return Result.INVALID;
        byte[] owned = bytes.clone();
        var result = AbilityResultValidator.validateAbilityResultBytes(owned);
        if (result == null) return Result.INVALID;
        var identity = result.identity();
        if (!identity.serverId().equals(context.server) || !identity.worldId().equals(context.world) ||
                !identity.characterId().equals(context.character) ||
                !identity.requestId().toString().equals(expected.requestId()) ||
                !identity.invocationId().toString().equals(expected.invocationId()) ||
                !identity.serverEpochId().toString().equals(expected.serverEpochId()) ||
                identity.policyRevision() != context.policyRevision)
            return Result.INELIGIBLE;
        UUID operation = result instanceof AbilityResultValidator.ObservePlayerResult observe
                ? observe.queryId() : ((AbilityResultValidator.StrikeLightningResult) result).actionId();
        BooleanSupplier fresh = () -> {
            if (!context.currentAccessAndFacts.getAsBoolean()) return false;
            if (result instanceof AbilityResultValidator.ObservePlayerResult observe && observe.facts() != null) {
                if (observe.facts().observedAt() != context.observedEpochMillis ||
                        !observe.facts().targetPlayerId().equals(context.target)) return false;
                long age = Math.subtractExact(clock.getAsLong(), context.observedLocalNanos);
                return age >= 0 && age <= 2_000_000_000L;
            }
            // Lightning outcome authority/durability is not established by this test context.
            return result instanceof AbilityResultValidator.ObservePlayerResult;
        };
        return deliverChecked(handle, expected, operation, transition, deadlineNanos, owned, fresh, true);
    }

    private Result deliverChecked(AbilityRequestAuthority.Handle handle,
                                  AbilityRequestAuthority.ExpectedContext expected, UUID operationId,
                                  long transition, long deadlineNanos, byte[] encodedDecision,
                                  BooleanSupplier freshness, boolean normativeResult) {
        if (!eligible(handle, expected, deadlineNanos)) return Result.INELIGIBLE;
        if (!fresh(freshness)) return Result.INELIGIBLE;
        if (operationId == null || operationId.variant() != 2 || operationId.version() < 1 ||
                operationId.version() > 5 || transition < 0 || transition > 9_007_199_254_740_991L ||
                encodedDecision == null || encodedDecision.length > AbilityCatalogue.MAX_RESULT_BYTES)
            return Result.INVALID;
        byte[] bytes = encodedDecision.clone();
        if (!normativeResult && LocalAbilityDecisionCodec.decode(bytes) == null) return Result.INVALID;
        if (sink == null) return Result.UNAVAILABLE;
        RequestRecords request = requests.get(handle);
        if (request != null && (!request.expected.equals(expected) || request.deadline != deadlineNanos))
            return Result.INELIGIBLE; // retries cannot replace attribution or extend the first deadline
        Key key = new Key(operationId, transition);
        Entry previous = request == null ? null : request.entries.get(key);
        if (previous != null)
            return Arrays.equals(previous.bytes, bytes) ? Result.DUPLICATE : Result.CONFLICT;
        int charge = bytes.length + RECORD_OVERHEAD;
        if (request == null && requests.size() >= MAX_OWNERS ||
                request != null && request.entries.size() >= MAX_RECORDS ||
                charge > byteLimit - retainedBytes) return Result.CAPACITY;
        if (request == null) {
            request = new RequestRecords(expected, deadlineNanos);
            requests.put(handle, request);
        }
        Entry entry = new Entry(bytes, charge, freshness);
        request.entries.put(key, entry);
        retainedBytes += charge;
        if (!eligible(handle, expected, deadlineNanos) || !fresh(freshness)) {
            entry.disposition = Disposition.FAILED_BEFORE_HANDOFF;
            return Result.INELIGIBLE;
        }
        entry.disposition = Disposition.SUBMITTED;
        try {
            CompletionStage<Receipt> stage = sink.handoff(bytes.clone());
            if (stage == null) throw new IllegalStateException("missing handoff stage");
            entry.completion = stage.toCompletableFuture();
            if (entry.completion == null) throw new IllegalStateException("missing handoff future");
            return completeEntry(handle, request, entry);
        } catch (RuntimeException uncertain) {
            // The sink might have accepted before throwing. Do not infer an unsent result.
        }
        entry.disposition = Disposition.UNKNOWN_HANDOFF;
        return Result.UNKNOWN_HANDOFF;
    }

    /**
     * Called on the owner's normal evaluation thread, never from a future callback.
     * Does not wait, cancel upstream work, resend bytes, or restore old eligibility.
     */
    synchronized Result completePending(AbilityRequestAuthority.Handle handle,
                                         AbilityRequestAuthority.ExpectedContext expected,
                                         UUID operation, long transition) {
        RequestRecords request = requests.get(handle);
        if (request == null || !request.expected.equals(expected)) return Result.INELIGIBLE;
        Entry entry = request.entries.get(new Key(operation, transition));
        if (entry == null) return Result.INVALID;
        if (entry.disposition == Disposition.CONFIRMED_HANDOFF) return Result.DUPLICATE;
        if (entry.disposition == Disposition.UNKNOWN_HANDOFF) return Result.UNKNOWN_HANDOFF;
        if (entry.disposition != Disposition.SUBMITTED) return Result.INELIGIBLE;
        return completeEntry(handle, request, entry);
    }

    private Result completeEntry(AbilityRequestAuthority.Handle handle, RequestRecords request, Entry entry) {
        if (!eligible(handle, request.expected, request.deadline) || !fresh(entry.freshness)) {
            entry.disposition = Disposition.UNKNOWN_HANDOFF;
            return Result.UNKNOWN_HANDOFF;
        }
        if (entry.completion == null || !entry.completion.isDone()) return Result.SUBMITTED;
        try {
            Receipt receipt = entry.completion.join(); // isDone above; no wait on the owner thread
            if (receipt == Receipt.CONFIRMED_HANDOFF &&
                    eligible(handle, request.expected, request.deadline) && fresh(entry.freshness)) {
                entry.disposition = Disposition.CONFIRMED_HANDOFF;
                return Result.CONFIRMED_HANDOFF;
            }
        } catch (RuntimeException uncertain) {
            // Exceptional or cancelled completion is not evidence of an unsent handoff.
        }
        entry.disposition = Disposition.UNKNOWN_HANDOFF;
        return Result.UNKNOWN_HANDOFF;
    }

    private static boolean fresh(BooleanSupplier freshness) {
        try { return freshness.getAsBoolean(); }
        catch (RuntimeException unavailable) { return false; }
    }

    private boolean eligible(AbilityRequestAuthority.Handle handle,
                             AbilityRequestAuthority.ExpectedContext expected, long deadline) {
        try {
            if (expected == null || !owner.ownsCurrent(handle, expected)) return false;
            long now = clock.getAsLong();
            return Math.subtractExact(now, expected.capturedAtNanos()) >= 0 &&
                    Math.subtractExact(deadline, expected.capturedAtNanos()) > 0 &&
                    Math.subtractExact(deadline, now) > 0;
        } catch (RuntimeException stale) {
            return false;
        }
    }

    /** Only an already-retired request may release local metadata; no ledger state is touched. */
    synchronized boolean retire(AbilityRequestAuthority.Handle handle) {
        RequestRecords records = requests.get(handle);
        if (records == null) return false;
        if (owner.retainsHandle(handle)) return false;
        requests.remove(handle);
        for (Entry entry : records.entries.values()) retainedBytes -= entry.charge;
        return true;
    }

    synchronized Disposition disposition(AbilityRequestAuthority.Handle handle, UUID operation, long transition) {
        var request = requests.get(handle);
        var entry = request == null ? null : request.entries.get(new Key(operation, transition));
        return entry == null ? Disposition.NOT_ATTEMPTED : entry.disposition;
    }
    synchronized int retainedBytes() { return retainedBytes; }
    synchronized int retainedOwners() { return requests.size(); }
    private record Key(UUID operation, long transition) {}
    private static final class RequestRecords {
        final AbilityRequestAuthority.ExpectedContext expected;
        final long deadline;
        final Map<Key, Entry> entries = new HashMap<>();
        RequestRecords(AbilityRequestAuthority.ExpectedContext expected, long deadline) {
            this.expected = expected;
            this.deadline = deadline;
        }
    }
    private static final class Entry {
        final byte[] bytes;
        final int charge;
        final BooleanSupplier freshness;
        CompletableFuture<Receipt> completion;
        Disposition disposition = Disposition.NOT_ATTEMPTED;
        Entry(byte[] bytes, int charge, BooleanSupplier freshness) {
            this.bytes = bytes;
            this.charge = charge;
            this.freshness = freshness;
        }
    }
}
