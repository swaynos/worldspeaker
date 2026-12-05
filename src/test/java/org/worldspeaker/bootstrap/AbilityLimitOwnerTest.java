package org.worldspeaker.bootstrap;

import org.junit.jupiter.api.Test;
import org.worldspeaker.ability.AbilityPolicyResolver;
import org.worldspeaker.ability.AbilityValidation;
import org.worldspeaker.compat.AbilityPolicy;

import java.util.ArrayList;
import java.util.EnumSet;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicLong;

import static org.junit.jupiter.api.Assertions.*;

class AbilityLimitOwnerTest {
    private static final String REQUESTER = "00000000-0000-4000-8000-000000000101";
    private static final String EPOCH = "00000000-0000-4000-8000-000000000102";
    private static final AbilityValidation.Binding BINDING = new AbilityValidation.Binding(
            "server-test", "world-test", "character-test", "agent-test");

    @Test
    void everyUnresolvedPolicyCheckHasAnExplicitFailClosedAccountingHoldPhase() {
        var required = EnumSet.of(
                AbilityPolicyResolver.UnresolvedCheck.AUTHENTICATED_REQUEST_ELIGIBILITY,
                AbilityPolicyResolver.UnresolvedCheck.REQUESTER_CONNECTED,
                AbilityPolicyResolver.UnresolvedCheck.CURRENT_WORLD_INSTANCE,
                AbilityPolicyResolver.UnresolvedCheck.TARGET_RESOLUTION,
                AbilityPolicyResolver.UnresolvedCheck.TARGET_CONNECTED_ALIVE_NON_SPECTATING,
                AbilityPolicyResolver.UnresolvedCheck.SAME_DIMENSION,
                AbilityPolicyResolver.UnresolvedCheck.REQUESTER_TARGET_RANGE,
                AbilityPolicyResolver.UnresolvedCheck.WORLD_BORDER,
                AbilityPolicyResolver.UnresolvedCheck.GRANT_REGION,
                AbilityPolicyResolver.UnresolvedCheck.TARGET_CHUNK_LOADED_AND_TICKING,
                AbilityPolicyResolver.UnresolvedCheck.LIGHTNING_SKY_ACCESS,
                AbilityPolicyResolver.UnresolvedCheck.PROTECTED_SPAWN,
                AbilityPolicyResolver.UnresolvedCheck.EXTERNAL_CLAIMS_AUTHORITY,
                AbilityPolicyResolver.UnresolvedCheck.DAMAGE_NONLETHAL_QUALIFICATION);
        var deferred = EnumSet.of(
                AbilityPolicyResolver.UnresolvedCheck.NORMATIVE_WORLD_IDENTITY_MAPPING,
                AbilityPolicyResolver.UnresolvedCheck.OBSERVATION_FRESHNESS,
                AbilityPolicyResolver.UnresolvedCheck.EXECUTION_BOUNDARY_POLICY_RECHECK,
                AbilityPolicyResolver.UnresolvedCheck.DURABLE_PREPARATION,
                AbilityPolicyResolver.UnresolvedCheck.TICK_THREAD_REVALIDATION,
                AbilityPolicyResolver.UnresolvedCheck.NATIVE_LIGHTNING_SIDE_EFFECT_SUPPRESSION,
                AbilityPolicyResolver.UnresolvedCheck.AUTHORITATIVE_OUTCOME_IDENTITY_MAPPING,
                AbilityPolicyResolver.UnresolvedCheck.UNKNOWN_OUTCOME_PERSISTENCE);
        var checkedByHold = EnumSet.of(AbilityPolicyResolver.UnresolvedCheck.ATOMIC_LIMIT_ADMISSION);
        var classified = EnumSet.noneOf(AbilityPolicyResolver.UnresolvedCheck.class);

        for (AbilityPolicyResolver.UnresolvedCheck check : AbilityPolicyResolver.UnresolvedCheck.values()) {
            AbilityLimitOwner.AccountingHoldPhase phase = AbilityLimitOwner.accountingHoldPhase(check);
            assertNotNull(phase, check.name());
            classified.add(check);
            assertEquals(required.contains(check) ? AbilityLimitOwner.AccountingHoldPhase.REQUIRED_BEFORE_HOLD :
                            deferred.contains(check) ? AbilityLimitOwner.AccountingHoldPhase.DEFERRED_AFTER_HOLD :
                                    AbilityLimitOwner.AccountingHoldPhase.CHECKED_BY_HOLD,
                    phase, check.name());
        }
        assertEquals(EnumSet.allOf(AbilityPolicyResolver.UnresolvedCheck.class), classified);
        assertEquals(EnumSet.allOf(AbilityPolicyResolver.UnresolvedCheck.class),
                union(required, deferred, checkedByHold));
        assertEquals(AbilityLimitOwner.AccountingHoldPhase.REQUIRED_BEFORE_HOLD,
                AbilityLimitOwner.accountingHoldPhase(null), "unknown/null checks fail closed");
        assertFalse(AbilityLimitOwner.unresolvedChecksPermitAccountingHold(null));
        assertFalse(AbilityLimitOwner.unresolvedChecksPermitAccountingHold(List.of(
                AbilityPolicyResolver.UnresolvedCheck.ATOMIC_LIMIT_ADMISSION,
                AbilityPolicyResolver.UnresolvedCheck.WORLD_BORDER)));
        List<AbilityPolicyResolver.UnresolvedCheck> allowlisted = new ArrayList<>(deferred);
        allowlisted.add(AbilityPolicyResolver.UnresolvedCheck.ATOMIC_LIMIT_ADMISSION);
        assertTrue(AbilityLimitOwner.unresolvedChecksPermitAccountingHold(allowlisted));
        assertFalse(AbilityLimitOwner.unresolvedChecksPermitAccountingHold(
                java.util.Arrays.asList((AbilityPolicyResolver.UnresolvedCheck) null)));
    }

    @Test
    void isolatedOwnerDerivesDemandHoldsCompetingRequestAndReleasesForLaterAdmission() {
        AtomicLong clock = new AtomicLong(10_000_000_000L);
        AtomicBoolean current = new AtomicBoolean(true);
        AbilityLimitLedger ledger = new AbilityLimitLedger(clock::get);
        AbilityPolicy policy = observePolicy();
        SimulatedPort port = new SimulatedPort(current);
        AbilityRequestAuthority.IsolatedOwner owner = AbilityRequestAuthority.isolatedSimulationOwner(
                port, ledger, true);

        Admitted first = admit(owner, policy, clock.get(), 110);
        Admitted second = admit(owner, policy, clock.get(), 111);
        AbilityRequestAuthority.GateCheck firstCheck = AbilityRequestAuthority.evaluateGate(
                first.handle(), first.expected(), new AbilityValidation.ObserveInput(REQUESTER), clock.get());
        assertFalse(firstCheck.staleContext());
        assertFalse(firstCheck.permissionDenied());
        assertEquals(1, owner.retainedHoldsForTesting());
        assertEquals(1, ledger.snapshotForTests().liveHolds());

        AbilityRequestAuthority.GateCheck blocked = AbilityRequestAuthority.evaluateGate(
                second.handle(), second.expected(), new AbilityValidation.ObserveInput(REQUESTER), clock.get());
        assertEquals(AbilityRequestAuthority.GateCause.CONCURRENCY_LIMITED, blocked.cause());
        assertEquals(1, ledger.snapshotForTests().liveHolds(), "the competing request installs no partial hold");

        assertEquals(1, owner.releaseRetainedHoldsForTesting());
        assertEquals(0, ledger.snapshotForTests().liveHolds());
        AbilityRequestAuthority.GateCheck afterRelease = AbilityRequestAuthority.evaluateGate(
                second.handle(), second.expected(), new AbilityValidation.ObserveInput(REQUESTER), clock.get());
        assertFalse(afterRelease.staleContext());
        assertFalse(afterRelease.permissionDenied());
        assertEquals(1, owner.retainedHoldsForTesting(), "release restores pre-start allowance for a later request");
        assertEquals(1, owner.retainedHoldsForTesting());
        owner.retire(second.admission().requestIdentity());
        owner.retire(first.admission().requestIdentity());
        assertEquals(0, ledger.snapshotForTests().liveHolds());
        assertEquals(0, ledger.snapshotForTests().chargedNodes());
        assertEquals(0, port.livePacketObservations);
    }

    @Test
    void isolatedRevocationBetweenHoldAndStartReleasesWithoutCharging() {
        AtomicLong clock = new AtomicLong(20_000_000_000L);
        AtomicBoolean current = new AtomicBoolean(true);
        AbilityLimitLedger ledger = new AbilityLimitLedger(clock::get);
        SimulatedPort port = new SimulatedPort(current);
        AbilityRequestAuthority.IsolatedOwner owner = AbilityRequestAuthority.isolatedSimulationOwner(
                port, ledger, true);
        Admitted request = admit(owner, observePolicy(), clock.get(), 120);

        AbilityRequestAuthority.GateCheck check = AbilityRequestAuthority.evaluateGate(request.handle(),
                request.expected(), new AbilityValidation.ObserveInput(REQUESTER), clock.get());
        assertFalse(check.permissionDenied());
        assertEquals(1, owner.retainedHoldsForTesting());
        current.set(false);
        AbilityLimitLedger.StartResult start = owner.startFirstRetainedForTesting(clock::get);
        assertFalse(start.started());
        assertEquals(AbilityLimitLedger.Reason.STALE_TOKEN, start.reason());
        assertEquals(0, owner.retainedHoldsForTesting());
        assertEquals(0, ledger.snapshotForTests().liveHolds());
        assertEquals(0, ledger.snapshotForTests().chargedNodes());
        owner.retire(request.admission().requestIdentity());
    }

    @Test
    void retainedReadAndLightningStartUseTheirFirstAdmissionAndInclusiveNanosecondEdges() {
        assertObserveStartBoundary(TimeUnit.MILLISECONDS.toNanos(1_000) - 1, true);
        assertObserveStartBoundary(TimeUnit.MILLISECONDS.toNanos(1_000), true);
        assertObserveStartBoundary(TimeUnit.MILLISECONDS.toNanos(1_000) + 1, false);

        assertLightningStartBoundary(TimeUnit.MILLISECONDS.toNanos(5_000) - 1, true);
        assertLightningStartBoundary(TimeUnit.MILLISECONDS.toNanos(5_000), true);
        assertLightningStartBoundary(TimeUnit.MILLISECONDS.toNanos(5_000) + 1, false);
    }

    @Test
    void strictDialogueOwnerExpiryCanPrecedeInclusiveOriginalInvocationLimit() {
        long capturedAt = 30_000_000_000L;
        AtomicLong clock = new AtomicLong(capturedAt);
        AtomicBoolean current = new AtomicBoolean(true);
        AbilityLimitLedger ledger = new AbilityLimitLedger(clock::get);
        SimulatedPort port = new SimulatedPort(current, clock);
        AbilityRequestAuthority.IsolatedOwner owner = AbilityRequestAuthority.isolatedSimulationOwner(
                port, ledger, true);
        Admitted request = admit(owner, observePolicy(), capturedAt, 130);

        clock.set(capturedAt + TimeUnit.SECONDS.toNanos(15) - 1);
        AbilityRequestAuthority.GateCheck before = AbilityRequestAuthority.evaluateGate(request.handle(),
                request.expected(), new AbilityValidation.ObserveInput(REQUESTER), clock.get());
        assertFalse(before.staleContext(), "the request owner is live one nanosecond before its strict expiry");
        assertEquals(1, owner.retainedHoldsForTesting());

        clock.set(capturedAt + TimeUnit.SECONDS.toNanos(15));
        AbilityRequestAuthority.GateCheck atOwnerExpiry = AbilityRequestAuthority.evaluateGate(request.handle(),
                request.expected(), new AbilityValidation.ObserveInput(REQUESTER), clock.get());
        assertTrue(atOwnerExpiry.staleContext(),
                "the stricter live-request owner may deny at 15 seconds despite the inclusive ability age");
        assertTrue(AbilityWorkLimits.ageWithinInclusiveNanos(clock.get(), capturedAt,
                TimeUnit.SECONDS.toNanos(15)));
        owner.retire(request.admission().requestIdentity());
        assertEquals(0, ledger.snapshotForTests().chargedNodes());
    }

    @Test
    void workFactsAreValidatedBeforeReservationAndRefreshedAtIsolatedStart() {
        long capturedAt = 35_000_000_000L;
        AtomicLong reserveClock = new AtomicLong(capturedAt);
        AtomicBoolean requesterDimensionAvailable = new AtomicBoolean(false);
        SimulatedPort reservationPort = new SimulatedPort(new AtomicBoolean(true), null,
                requesterDimensionAvailable);
        AbilityLimitLedger reservationLedger = new AbilityLimitLedger(reserveClock::get);
        AbilityRequestAuthority.IsolatedOwner reservationOwner = AbilityRequestAuthority.isolatedSimulationOwner(
                reservationPort, reservationLedger, true);
        Admitted reservation = admit(reservationOwner, observePolicy(), capturedAt, 135);
        AbilityRequestAuthority.GateCheck missingAtReservation = AbilityRequestAuthority.evaluateGate(
                reservation.handle(), reservation.expected(), new AbilityValidation.ObserveInput(REQUESTER),
                reserveClock.get());
        assertEquals(AbilityRequestAuthority.GateCause.EXECUTION_UNAVAILABLE, missingAtReservation.cause());
        assertEquals(1, reservationPort.freshFactReads);
        assertEquals(0, reservationLedger.snapshotForTests().liveHolds(),
                "incomplete bounded-work facts install no reservation");
        reservationOwner.retire(reservation.admission().requestIdentity());

        AtomicLong startClock = new AtomicLong(capturedAt);
        AtomicBoolean dimensionAtStart = new AtomicBoolean(true);
        SimulatedPort startPort = new SimulatedPort(new AtomicBoolean(true), null, dimensionAtStart);
        AbilityLimitLedger startLedger = new AbilityLimitLedger(startClock::get);
        AbilityRequestAuthority.IsolatedOwner startOwner = AbilityRequestAuthority.isolatedSimulationOwner(
                startPort, startLedger, true);
        Admitted startRequest = admit(startOwner, observePolicy(), capturedAt, 136);
        AbilityRequestAuthority.GateCheck held = AbilityRequestAuthority.evaluateGate(startRequest.handle(),
                startRequest.expected(), new AbilityValidation.ObserveInput(REQUESTER), startClock.get());
        assertFalse(held.permissionDenied());
        assertEquals(1, startOwner.retainedHoldsForTesting());
        dimensionAtStart.set(false);

        AbilityLimitLedger.StartResult start = startOwner.startFirstRetainedForTesting(startClock::get);
        assertFalse(start.started());
        assertEquals(AbilityLimitLedger.Reason.INVALID_DEMAND, start.reason());
        assertEquals(2, startPort.freshFactReads,
                "the isolated start seam captures fresh work facts instead of reusing reservation facts");
        assertEquals(0, startLedger.snapshotForTests().liveHolds());
        assertEquals(0, startLedger.snapshotForTests().chargedNodes());
        startOwner.retire(startRequest.admission().requestIdentity());
    }

    private static void assertObserveStartBoundary(long startAgeNanos, boolean expectedStarted) {
        long capturedAt = 40_000_000_000L;
        long firstAdmissionAt = capturedAt + TimeUnit.SECONDS.toNanos(3);
        AtomicLong clock = new AtomicLong(capturedAt);
        AbilityLimitLedger ledger = new AbilityLimitLedger(clock::get);
        AbilityRequestAuthority.IsolatedOwner owner = AbilityRequestAuthority.isolatedSimulationOwner(
                new SimulatedPort(new AtomicBoolean(true)), ledger, true);
        Admitted request = admit(owner, observePolicy(), capturedAt, 140);

        clock.set(firstAdmissionAt);
        AbilityRequestAuthority.GateCheck held = AbilityRequestAuthority.evaluateGate(request.handle(),
                request.expected(), new AbilityValidation.ObserveInput(REQUESTER), clock.get());
        assertFalse(held.staleContext());
        assertFalse(held.permissionDenied(), "query acceptance is the origin for the read-age window");
        assertEquals(1, owner.retainedHoldsForTesting());

        clock.set(firstAdmissionAt + startAgeNanos);
        AbilityLimitLedger.StartResult start = owner.startFirstRetainedForTesting(clock::get);
        assertEquals(expectedStarted, start.started());
        if (expectedStarted) {
            assertEquals(AbilityLimitLedger.Reason.NONE, start.reason());
        } else {
            assertEquals(AbilityLimitLedger.Reason.INVALID_DEMAND, start.reason());
            assertEquals(0, ledger.snapshotForTests().chargedNodes());
            assertEquals(0, ledger.snapshotForTests().liveHolds());
        }
    }

    private static void assertLightningStartBoundary(long startAgeNanos, boolean expectedStarted) {
        long capturedAt = 50_000_000_000L;
        long firstAdmissionAt = capturedAt + TimeUnit.SECONDS.toNanos(3);
        AtomicLong clock = new AtomicLong(capturedAt);
        AbilityLimitLedger ledger = new AbilityLimitLedger(clock::get);
        AbilityRequestAuthority.IsolatedOwner owner = AbilityRequestAuthority.isolatedSimulationOwner(
                new SimulatedPort(new AtomicBoolean(true)), ledger, true);
        Admitted request = admit(owner, lightningPolicy(), capturedAt, 150);

        clock.set(firstAdmissionAt);
        AbilityRequestAuthority.GateCheck held = AbilityRequestAuthority.evaluateGate(request.handle(),
                request.expected(), new AbilityValidation.StrikeInput(REQUESTER, true), clock.get());
        assertFalse(held.staleContext());
        assertFalse(held.permissionDenied(), "the five-second action window starts at first server admission");
        assertEquals(1, owner.retainedHoldsForTesting());

        clock.set(firstAdmissionAt + startAgeNanos);
        AbilityLimitLedger.StartResult start = owner.startFirstRetainedForTesting(clock::get);
        assertEquals(expectedStarted, start.started());
        if (expectedStarted) {
            assertEquals(AbilityLimitLedger.Reason.NONE, start.reason());
        } else {
            assertEquals(AbilityLimitLedger.Reason.INVALID_DEMAND, start.reason());
            assertEquals(0, ledger.snapshotForTests().chargedNodes());
            assertEquals(0, ledger.snapshotForTests().liveHolds());
        }
    }

    @Test
    void replacementOwnerAndDifferentGrantCannotResetRequesterReservation() {
        AtomicLong clock = new AtomicLong(60_000_000_000L);
        AbilityLimitLedger ledger = new AbilityLimitLedger(clock::get);
        var original = AbilityRequestAuthority.isolatedSimulationOwner(
                new SimulatedPort(new AtomicBoolean(true)), ledger, true);
        var replacement = AbilityRequestAuthority.isolatedSimulationOwner(
                new SimulatedPort(new AtomicBoolean(true)), ledger, true);
        Admitted first = admit(original, observePolicy(), clock.get(), 160);
        var alternatePolicy = new AbilityPolicy(4, List.of(new AbilityPolicy.Grant(
                "alternate-observe", "character-test", AbilityPolicy.OBSERVE, 1,
                List.of(REQUESTER), List.of(), List.of("minecraft:overworld"),
                64, false, false, null)), List.of(), "REQUIRED");
        Admitted next = admit(replacement, alternatePolicy, clock.get(), 161);
        var input = new AbilityValidation.ObserveInput(REQUESTER);
        var held = AbilityRequestAuthority.evaluateGate(first.handle(), first.expected(), input, clock.get());
        assertFalse(held.permissionDenied());
        assertEquals(1, ledger.snapshotForTests().liveHolds());
        var before = ledger.snapshotForTests();
        var blocked = AbilityRequestAuthority.evaluateGate(next.handle(), next.expected(), input, clock.get());
        assertEquals(AbilityRequestAuthority.GateCause.CONCURRENCY_LIMITED, blocked.cause());
        assertEquals(before, ledger.snapshotForTests(), "rejection must install no partial accounting state");
        assertEquals(0, replacement.retainedHoldsForTesting());
        original.retire(first.admission().requestIdentity());
        assertEquals(0, ledger.snapshotForTests().liveHolds());
        var admitted = AbilityRequestAuthority.evaluateGate(next.handle(), next.expected(), input, clock.get());
        assertFalse(admitted.permissionDenied());
        assertFalse(admitted.staleContext());
        assertEquals(1, replacement.retainedHoldsForTesting());
        replacement.retire(next.admission().requestIdentity());
        assertEquals(0, ledger.snapshotForTests().liveHolds());
        assertEquals(0, ledger.snapshotForTests().chargedNodes());
    }

    @Test
    void retirementBeforeStartInvalidatesTokenWithoutConsumingAllowance() {
        AtomicLong clock = new AtomicLong(65_000_000_000L);
        AbilityLimitLedger ledger = new AbilityLimitLedger(clock::get);
        var owner = AbilityRequestAuthority.isolatedSimulationOwner(
                new SimulatedPort(new AtomicBoolean(true)), ledger, true);
        Admitted request = admit(owner, observePolicy(), clock.get(), 165);
        AbilityRequestAuthority.evaluateGate(request.handle(), request.expected(),
                new AbilityValidation.ObserveInput(REQUESTER), clock.get());
        assertEquals(1, owner.retainedHoldsForTesting());
        owner.retire(request.admission().requestIdentity());
        var denied = owner.startFirstRetainedForTesting(clock::get);
        assertFalse(denied.started());
        assertEquals(AbilityLimitLedger.Reason.STALE_TOKEN, denied.reason());
        assertEquals(0, ledger.snapshotForTests().liveHolds());
        assertEquals(0, ledger.snapshotForTests().inFlight());
        assertEquals(0, ledger.snapshotForTests().chargedNodes());
        var replay = AbilityRequestAuthority.evaluateGate(request.handle(), request.expected(),
                new AbilityValidation.ObserveInput(REQUESTER), clock.get());
        assertTrue(replay.staleContext());
        assertEquals(0, ledger.snapshotForTests().liveHolds());
    }

    @Test
    void retirementAfterReadStartCannotReleaseUnsettledWorkEvenAfterRateInterval() {
        AtomicLong clock = new AtomicLong(70_000_000_000L);
        AbilityLimitLedger ledger = new AbilityLimitLedger(clock::get);
        var original = AbilityRequestAuthority.isolatedSimulationOwner(
                new SimulatedPort(new AtomicBoolean(true)), ledger, true);
        Admitted first = admit(original, observePolicy(), clock.get(), 170);
        var input = new AbilityValidation.ObserveInput(REQUESTER);
        AbilityRequestAuthority.evaluateGate(first.handle(), first.expected(), input, clock.get());
        assertTrue(original.startFirstRetainedForTesting(clock::get).started());
        var started = ledger.snapshotForTests();
        assertEquals(1, started.inFlight());
        assertTrue(started.chargedNodes() > 0);
        original.retire(first.admission().requestIdentity());
        clock.addAndGet(TimeUnit.SECONDS.toNanos(31));
        original.cleanupAbilityLimits();
        assertEquals(1, ledger.snapshotForTests().inFlight(),
                "elapsed time and retired dialogue do not prove the read task settled");
        assertEquals(started.chargedNodes(), ledger.snapshotForTests().chargedNodes());
        var replacement = AbilityRequestAuthority.isolatedSimulationOwner(
                new SimulatedPort(new AtomicBoolean(true)), ledger, true);
        Admitted next = admit(replacement, observePolicy(), clock.get(), 171);
        var blocked = AbilityRequestAuthority.evaluateGate(next.handle(), next.expected(), input, clock.get());
        assertEquals(AbilityRequestAuthority.GateCause.CONCURRENCY_LIMITED, blocked.cause());
        assertEquals(1, ledger.snapshotForTests().inFlight());
        assertEquals(0, replacement.retainedHoldsForTesting());
    }

    @Test
    void changingObserveTargetAndQueryIdCannotBypassRequesterConcurrency() {
        AtomicLong clock = new AtomicLong(80_000_000_000L);
        AbilityLimitLedger ledger = new AbilityLimitLedger(clock::get);
        var owner = AbilityRequestAuthority.isolatedSimulationOwner(
                new SimulatedPort(new AtomicBoolean(true)), ledger, true);
        String otherTarget = id(190);
        var policy = new AbilityPolicy(4, List.of(new AbilityPolicy.Grant("observe-other",
                "character-test", AbilityPolicy.OBSERVE, 1, List.of(REQUESTER), List.of(otherTarget),
                List.of("minecraft:overworld"), 64, false, false, null)), List.of(), "REQUIRED");
        Admitted request = admit(owner, policy, clock.get(), 180);
        var first = owner.propose(request.admission().requestIdentity(), request.expected(), id(181),
                new AbilityValidation.ObserveInput(REQUESTER));
        assertNotNull(first);
        AbilityRequestAuthority.evaluateProposal(first, clock.get());
        assertEquals(1, ledger.snapshotForTests().liveHolds());
        var before = ledger.snapshotForTests();
        var next = owner.propose(request.admission().requestIdentity(), request.expected(), id(182),
                new AbilityValidation.ObserveInput(otherTarget));
        assertNotNull(next);
        assertEquals(AbilityRequestAuthority.GateCause.CONCURRENCY_LIMITED,
                AbilityRequestAuthority.evaluateProposal(next, clock.get()).cause());
        assertEquals(before, ledger.snapshotForTests());
        AbilityRequestAuthority.evaluateProposal(first, clock.get());
        assertEquals(before, ledger.snapshotForTests(), "same query ID must not reserve twice");
        assertEquals(1, owner.releaseRetainedHoldsForTesting());
        AbilityRequestAuthority.evaluateProposal(next, clock.get());
        assertEquals(1, ledger.snapshotForTests().liveHolds(), "fresh query remains distinct after release");
        owner.retire(request.admission().requestIdentity());
        assertEquals(0, ledger.snapshotForTests().chargedNodes());
    }

    @Test
    void seventeenIndependentObserveOwnersShareSixteenCharacterSlots() {
        AtomicLong clock = new AtomicLong(85_000_000_000L);
        AbilityLimitLedger ledger = new AbilityLimitLedger(clock::get);
        List<String> players = java.util.stream.IntStream.range(0, 17)
                .mapToObj(i -> id(300 + i)).toList();
        var policy = new AbilityPolicy(4, List.of(new AbilityPolicy.Grant("observe-character",
                "character-test", AbilityPolicy.OBSERVE, 1, players, List.of(),
                List.of("minecraft:overworld"), 64, false, false, null)), List.of(), "REQUIRED");
        List<AbilityRequestAuthority.IsolatedOwner> owners = new ArrayList<>();
        List<Admitted> requests = new ArrayList<>();
        for (int i = 0; i < 17; i++) {
            var owner = AbilityRequestAuthority.isolatedSimulationOwner(
                    new SimulatedPort(new AtomicBoolean(true)), ledger, true);
            owners.add(owner);
            var request = admit(owner, policy, clock.get(), 400 + i, players.get(i));
            requests.add(request);
            var before = ledger.snapshotForTests();
            var result = AbilityRequestAuthority.evaluateGate(request.handle(), request.expected(),
                    new AbilityValidation.ObserveInput(players.get(i)), clock.get());
            if (i < 16) {
                assertEquals(1, owner.retainedHoldsForTesting());
                assertEquals(i + 1, ledger.snapshotForTests().liveHolds());
            } else {
                assertEquals(AbilityRequestAuthority.GateCause.CONCURRENCY_LIMITED, result.cause());
                assertEquals(before, ledger.snapshotForTests());
            }
        }
        owners.get(0).retire(requests.get(0).admission().requestIdentity());
        var waiting = requests.get(16);
        AbilityRequestAuthority.evaluateGate(waiting.handle(), waiting.expected(),
                new AbilityValidation.ObserveInput(players.get(16)), clock.get());
        assertEquals(1, owners.get(16).retainedHoldsForTesting());
        assertEquals(16, ledger.snapshotForTests().liveHolds());
        for (int i = 0; i < 17; i++) owners.get(i).retire(requests.get(i).admission().requestIdentity());
        assertEquals(0, ledger.snapshotForTests().liveHolds());
        assertEquals(0, ledger.snapshotForTests().chargedNodes());
    }

    @Test
    void differentLightningRequestersAndTargetsStillShareCharacterConcurrency() {
        AtomicLong clock = new AtomicLong(90_000_000_000L);
        AbilityLimitLedger ledger = new AbilityLimitLedger(clock::get);
        var firstOwner = AbilityRequestAuthority.isolatedSimulationOwner(
                new SimulatedPort(new AtomicBoolean(true)), ledger, true);
        var secondOwner = AbilityRequestAuthority.isolatedSimulationOwner(
                new SimulatedPort(new AtomicBoolean(true)), ledger, true);
        String secondPlayer = id(191);
        var policy = new AbilityPolicy(4, List.of(new AbilityPolicy.Grant("lightning-pair",
                "character-test", AbilityPolicy.LIGHTNING, 1, List.of(REQUESTER, secondPlayer), List.of(),
                List.of("minecraft:overworld"), 64, true, false, null)), List.of(), "NONE");
        Admitted first = admit(firstOwner, policy, clock.get(), 192);
        Admitted second = admit(secondOwner, policy, clock.get(), 193, secondPlayer);
        AbilityRequestAuthority.evaluateGate(first.handle(), first.expected(),
                new AbilityValidation.StrikeInput(REQUESTER, true), clock.get());
        assertEquals(1, ledger.snapshotForTests().liveHolds());
        var before = ledger.snapshotForTests();
        assertEquals(AbilityRequestAuthority.GateCause.CONCURRENCY_LIMITED,
                AbilityRequestAuthority.evaluateGate(second.handle(), second.expected(),
                        new AbilityValidation.StrikeInput(secondPlayer, true), clock.get()).cause());
        assertEquals(before, ledger.snapshotForTests(), "character rejection installs no requester/target rows");
        firstOwner.retire(first.admission().requestIdentity());
        AbilityRequestAuthority.evaluateGate(second.handle(), second.expected(),
                new AbilityValidation.StrikeInput(secondPlayer, true), clock.get());
        assertEquals(1, secondOwner.retainedHoldsForTesting());
        secondOwner.retire(second.admission().requestIdentity());
        assertEquals(0, ledger.snapshotForTests().liveHolds());
    }

    @Test
    void alternateLightningGrantCannotBypassHoldAndDamageNeverInstallsPartialAccounting() {
        AtomicLong clock = new AtomicLong(95_000_000_000L);
        AbilityLimitLedger ledger = new AbilityLimitLedger(clock::get);
        var original = AbilityRequestAuthority.isolatedSimulationOwner(
                new SimulatedPort(new AtomicBoolean(true)), ledger, true);
        var alternate = AbilityRequestAuthority.isolatedSimulationOwner(
                new SimulatedPort(new AtomicBoolean(true)), ledger, true);
        var alternatePolicy = new AbilityPolicy(5, List.of(new AbilityPolicy.Grant("alternate-lightning",
                "character-test", AbilityPolicy.LIGHTNING, 1, List.of(REQUESTER), List.of(),
                List.of("minecraft:overworld"), 32, true, true, 3.0)), List.of(), "NONE");
        Admitted first = admit(original, lightningPolicy(), clock.get(), 194);
        Admitted second = admit(alternate, alternatePolicy, clock.get(), 195);
        var visual = new AbilityValidation.StrikeInput(REQUESTER, true);
        var damage = new AbilityValidation.StrikeInput(REQUESTER, false);
        AbilityRequestAuthority.evaluateGate(first.handle(), first.expected(), visual, clock.get());
        assertEquals(1, ledger.snapshotForTests().liveHolds());
        var before = ledger.snapshotForTests();
        assertEquals(AbilityRequestAuthority.GateCause.CONCURRENCY_LIMITED,
                AbilityRequestAuthority.evaluateGate(second.handle(), second.expected(), visual, clock.get()).cause());
        assertEquals(before, ledger.snapshotForTests());
        var damageProposal = alternate.propose(second.admission().requestIdentity(), second.expected(),
                id(196), damage);
        assertNotNull(damageProposal);
        assertEquals(AbilityRequestAuthority.GateCause.EXECUTION_UNAVAILABLE,
                AbilityRequestAuthority.evaluateProposal(damageProposal, clock.get()).cause());
        assertEquals(before, ledger.snapshotForTests());
        original.retire(first.admission().requestIdentity());
        var released = ledger.snapshotForTests();
        assertEquals(AbilityRequestAuthority.GateCause.EXECUTION_UNAVAILABLE,
                AbilityRequestAuthority.evaluateProposal(damageProposal, clock.get()).cause());
        assertEquals(released, ledger.snapshotForTests(),
                "damage remains unavailable even without competing work; it consumes no hold or invocation");
        AbilityRequestAuthority.evaluateGate(second.handle(), second.expected(), visual, clock.get());
        assertEquals(1, alternate.retainedHoldsForTesting(),
                "the same invocation may still reserve visual work after a pre-reservation damage refusal");
        alternate.retire(second.admission().requestIdentity());
        assertEquals(0, ledger.snapshotForTests().liveHolds());
        assertEquals(0, ledger.snapshotForTests().chargedNodes());
    }

    @Test
    void freshLightningActionIdCannotConsumeOneInvocationTwiceAfterStart() {
        AtomicLong clock = new AtomicLong(100_000_000_000L);
        AbilityLimitLedger ledger = new AbilityLimitLedger(clock::get);
        var owner = AbilityRequestAuthority.isolatedSimulationOwner(
                new SimulatedPort(new AtomicBoolean(true)), ledger, true);
        Admitted request = admit(owner, lightningPolicy(), clock.get(), 200);
        var input = new AbilityValidation.StrikeInput(REQUESTER, true);
        var first = owner.propose(request.admission().requestIdentity(), request.expected(), id(201), input);
        assertNotNull(first);
        AbilityRequestAuthority.evaluateProposal(first, clock.get());
        assertTrue(owner.startFirstRetainedForTesting(clock::get).started());
        var before = ledger.snapshotForTests();
        var second = owner.propose(request.admission().requestIdentity(), request.expected(), id(202), input);
        assertNotNull(second);
        AbilityRequestAuthority.evaluateProposal(second, clock.get());
        assertEquals(before, ledger.snapshotForTests(), "new action ID cannot reserve or charge again");
        assertFalse(owner.startFirstRetainedForTesting(clock::get).started());
        owner.retire(request.admission().requestIdentity());
        assertEquals(1, ledger.snapshotForTests().inFlight(), "retirement does not establish action outcome");
    }

    @Test
    void validReplacementEpochAndGenerationsDoNotResetSharedReservation() {
        for (int changed = 0; changed < 4; changed++) {
            AtomicLong clock = new AtomicLong(105_000_000_000L);
            AbilityLimitLedger ledger = new AbilityLimitLedger(clock::get);
            var original = AbilityRequestAuthority.isolatedSimulationOwner(
                    new SimulatedPort(new AtomicBoolean(true)), ledger, true);
            var replacement = AbilityRequestAuthority.isolatedSimulationOwner(
                    new SimulatedPort(new AtomicBoolean(true)), ledger, true);
            Admitted first = admit(original, observePolicy(), clock.get(), 205);
            AbilityRequestAuthority.evaluateGate(first.handle(), first.expected(),
                    new AbilityValidation.ObserveInput(REQUESTER), clock.get());
            assertEquals(1, ledger.snapshotForTests().liveHolds());
            Admitted next = admit(replacement, observePolicy(), clock.get(), 206, REQUESTER,
                    changed == 0 ? id(207) : EPOCH, changed == 1 ? 2 : 1,
                    changed == 2 ? 1 : 0, changed == 3 ? 2 : 1);
            var before = ledger.snapshotForTests();
            var blocked = AbilityRequestAuthority.evaluateGate(next.handle(), next.expected(),
                    new AbilityValidation.ObserveInput(REQUESTER), clock.get());
            assertFalse(blocked.staleContext(), "new admission has internally matching current context");
            assertEquals(AbilityRequestAuthority.GateCause.CONCURRENCY_LIMITED, blocked.cause());
            assertEquals(before, ledger.snapshotForTests());
            original.retire(first.admission().requestIdentity());
            AbilityRequestAuthority.evaluateGate(next.handle(), next.expected(),
                    new AbilityValidation.ObserveInput(REQUESTER), clock.get());
            assertEquals(1, replacement.retainedHoldsForTesting());
            replacement.retire(next.admission().requestIdentity());
            assertEquals(0, ledger.snapshotForTests().liveHolds());
        }
    }

    @Test
    void changedEpochOrGenerationCannotUseAnExistingHandleOrInstallAccountingState() {
        AtomicLong clock = new AtomicLong(110_000_000_000L);
        AbilityLimitLedger ledger = new AbilityLimitLedger(clock::get);
        var owner = AbilityRequestAuthority.isolatedSimulationOwner(
                new SimulatedPort(new AtomicBoolean(true)), ledger, true);
        Admitted request = admit(owner, observePolicy(), clock.get(), 210);
        var e = request.expected();
        for (int changed = 0; changed < 4; changed++) {
            var mismatch = new AbilityRequestAuthority.ExpectedContext(e.requestIdentity(),
                    e.configurationSnapshot(), e.configurationHash(), e.binding(), e.requestId(),
                    e.invocationId(), e.requesterId(), e.audiencePlayerId(),
                    changed == 0 ? id(211) : e.serverEpochId(),
                    e.serviceGeneration() + (changed == 1 ? 1 : 0),
                    e.gateGeneration() + (changed == 2 ? 1 : 0),
                    e.peerGeneration() + (changed == 3 ? 1 : 0), e.capturedAtNanos());
            var before = ledger.snapshotForTests();
            assertTrue(AbilityRequestAuthority.evaluateGate(request.handle(), mismatch,
                    new AbilityValidation.ObserveInput(REQUESTER), clock.get()).staleContext());
            assertEquals(before, ledger.snapshotForTests());
        }
        AbilityRequestAuthority.evaluateGate(request.handle(), e,
                new AbilityValidation.ObserveInput(REQUESTER), clock.get());
        assertEquals(1, ledger.snapshotForTests().liveHolds(), "matching context remains a positive control");
        owner.retire(request.admission().requestIdentity());
    }

    @Test
    void localDecisionUsesOwnerCorrelationAndRejectsForeignRetiredAndMismatchedHandles() {
        AtomicLong clock = new AtomicLong(120_000_000_000L);
        AtomicBoolean current = new AtomicBoolean(true);
        AbilityLimitLedger ledger = new AbilityLimitLedger(clock::get);
        var owner = AbilityRequestAuthority.isolatedSimulationOwner(new SimulatedPort(current), ledger, true);
        var foreign = AbilityRequestAuthority.isolatedSimulationOwner(
                new SimulatedPort(new AtomicBoolean(true)), ledger, true);
        Admitted first = admit(owner, observePolicy(), clock.get(), 220);
        Admitted second = admit(owner, observePolicy(), clock.get(), 221);
        byte[] input = ("{\"abilityId\":\"" + AbilityPolicy.OBSERVE +
                "\",\"contractVersion\":1,\"arguments\":{\"targetPlayerId\":\"" + REQUESTER + "\"}}")
                .getBytes(java.nio.charset.StandardCharsets.UTF_8);
        var local = owner.decideLocal(first.handle(), first.expected(), input, id(222), clock.get());
        assertNotNull(local);
        assertEquals(first.admission().packetCapture().eventId(), local.eventId());
        assertEquals(first.admission().requestId(), local.requestId());
        assertEquals(first.admission().invocationId(), local.invocationId());
        assertEquals(REQUESTER, local.audiencePlayerId());
        assertEquals(clock.get(), local.capturedAtNanos());
        assertFalse(local.liveOrigin(), "synthetic evidence must not become a live event");
        assertEquals("minecraft_server", local.sourceComponent());
        assertEquals(org.worldspeaker.ability.LocalAbilityDecision.Reason.EXECUTION_UNAVAILABLE,
                local.decision().reason());
        var blocked = owner.decideLocal(second.handle(), second.expected(), input, id(223), clock.get());
        assertEquals(org.worldspeaker.ability.LocalAbilityDecision.Reason.CONCURRENCY_LIMITED,
                blocked.decision().reason());
        assertNull(blocked.decision().retryAfterMs());
        var before = ledger.snapshotForTests();
        assertNull(foreign.decideLocal(first.handle(), first.expected(), input, id(224), clock.get()));
        assertNull(owner.decideLocal(first.handle(), second.expected(), input, id(224), clock.get()));
        assertEquals(before, ledger.snapshotForTests());
        var malformed = owner.decideLocal(first.handle(), first.expected(),
                "{\"requestId\":\"spoof\"}".getBytes(java.nio.charset.StandardCharsets.UTF_8), null, clock.get());
        assertEquals(org.worldspeaker.ability.LocalAbilityDecision.Reason.INVALID_INPUT, malformed.decision().reason());
        assertEquals(first.admission().requestId(), malformed.requestId());
        assertEquals(before, ledger.snapshotForTests(), "parse refusal performs no accounting");
        var unsupported = owner.decideLocal(first.handle(), first.expected(),
                new String(input, java.nio.charset.StandardCharsets.UTF_8)
                        .replace("\"contractVersion\":1", "\"contractVersion\":2")
                        .getBytes(java.nio.charset.StandardCharsets.UTF_8), null, clock.get());
        assertNotNull(unsupported);
        assertEquals(org.worldspeaker.ability.LocalAbilityDecision.Reason.UNSUPPORTED_CONTRACT,
                unsupported.decision().reason());
        assertEquals(before, ledger.snapshotForTests());
        current.set(false);
        assertNull(owner.decideLocal(first.handle(), first.expected(), input, id(224), clock.get()));
        current.set(true);
        owner.retire(first.admission().requestIdentity());
        assertNull(owner.decideLocal(first.handle(), first.expected(), input, id(224), clock.get()));
        owner.retire(second.admission().requestIdentity());
    }

    @Test
    void localDecisionDoesNotSurviveRevocationInsideFreshFactCallback() {
        AtomicLong clock = new AtomicLong(130_000_000_000L);
        AtomicBoolean current = new AtomicBoolean(true);
        SimulatedPort delegate = new SimulatedPort(current);
        var port = new AbilityRequestAuthority.ReadOnlyAuthorityGamePort() {
            @Override public boolean isCurrent(AbilityRequestAuthority.Admission admission) {
                return delegate.isCurrent(admission);
            }
            @Override public boolean requesterMatches(AbilityRequestAuthority.Admission admission) {
                return delegate.requesterMatches(admission);
            }
            @Override public AbilityPolicyResolver.WorldFacts freshFacts(
                    AbilityRequestAuthority.Admission admission, AbilityValidation.Input intent) {
                var facts = delegate.freshFacts(admission, intent);
                current.set(false);
                return facts;
            }
        };
        AbilityLimitLedger ledger = new AbilityLimitLedger(clock::get);
        var owner = AbilityRequestAuthority.isolatedSimulationOwner(port, ledger, true);
        Admitted request = admit(owner, observePolicy(), clock.get(), 230);
        byte[] input = ("{\"abilityId\":\"" + AbilityPolicy.OBSERVE +
                "\",\"contractVersion\":1,\"arguments\":{\"targetPlayerId\":\"" + REQUESTER + "\"}}")
                .getBytes(java.nio.charset.StandardCharsets.UTF_8);
        assertNull(owner.decideLocal(request.handle(), request.expected(), input, id(231), clock.get()));
        assertEquals(0, ledger.snapshotForTests().liveHolds());
        assertEquals(0, ledger.snapshotForTests().chargedNodes());
        owner.retire(request.admission().requestIdentity());
    }

    @Test
    void deliveryDeduplicatesExactBytesRejectsConflictsAndNeverUsesProductionSink() {
        AtomicLong clock = new AtomicLong(140_000_000_000L);
        var owner = AbilityRequestAuthority.isolatedOwner(new SimulatedPort(new AtomicBoolean(true)));
        Admitted request = admit(owner, observePolicy(), clock.get(), 240);
        byte[] bytes = localBytes(org.worldspeaker.ability.LocalAbilityDecision.Reason.PERMISSION_DENIED);
        UUID operation = UUID.fromString(id(241));
        long deadline = clock.get() + TimeUnit.SECONDS.toNanos(1);
        var production = new AbilityResultDelivery(owner, clock::get);
        assertEquals(AbilityResultDelivery.Result.UNAVAILABLE,
                production.deliver(request.handle(), request.expected(), operation, 0, deadline, bytes));
        assertEquals(0, production.retainedBytes());
        assertEquals(0, production.retainedOwners());
        var calls = new java.util.concurrent.atomic.AtomicInteger();
        var delivery = AbilityResultDelivery.isolatedForTesting(owner, clock::get, payload -> {
            calls.incrementAndGet();
            payload[0] = 0; // the receiver cannot modify retained deduplication bytes
            return AbilityResultDelivery.Receipt.CONFIRMED_HANDOFF;
        }, AbilityResultDelivery.MAX_BYTES);
        assertEquals(AbilityResultDelivery.Result.CONFIRMED_HANDOFF,
                delivery.deliver(request.handle(), request.expected(), operation, 0, deadline, bytes));
        int retained = delivery.retainedBytes();
        assertEquals(AbilityResultDelivery.Result.DUPLICATE,
                delivery.deliver(request.handle(), request.expected(), operation, 0, deadline, bytes));
        assertEquals(AbilityResultDelivery.Result.CONFLICT,
                delivery.deliver(request.handle(), request.expected(), operation, 0, deadline,
                        localBytes(org.worldspeaker.ability.LocalAbilityDecision.Reason.INVALID_INPUT)));
        assertEquals(retained, delivery.retainedBytes());
        assertEquals(1, calls.get());
        assertFalse(delivery.retire(request.handle()));
        assertEquals(AbilityResultDelivery.Result.INELIGIBLE,
                delivery.deliver(request.handle(), request.expected(), operation, 1, deadline + 1, bytes));
        owner.retire(request.admission().requestIdentity());
        assertTrue(delivery.retire(request.handle()));
        assertEquals(0, delivery.retainedBytes());
        assertEquals(0, delivery.retainedOwners());
    }

    @Test
    void deliveryRejectsForeignStaleCancelledAndExpiredAuthorityWithoutHandoff() {
        AtomicLong clock = new AtomicLong(150_000_000_000L);
        AtomicBoolean current = new AtomicBoolean(true);
        var owner = AbilityRequestAuthority.isolatedOwner(new SimulatedPort(current));
        var foreign = AbilityRequestAuthority.isolatedOwner(new SimulatedPort(new AtomicBoolean(true)));
        Admitted request = admit(owner, observePolicy(), clock.get(), 250);
        Admitted other = admit(foreign, observePolicy(), clock.get(), 251);
        var calls = new java.util.concurrent.atomic.AtomicInteger();
        var delivery = AbilityResultDelivery.isolatedForTesting(owner, clock::get, bytes -> {
            calls.incrementAndGet();
            return AbilityResultDelivery.Receipt.CONFIRMED_HANDOFF;
        }, AbilityResultDelivery.MAX_BYTES);
        byte[] bytes = localBytes(org.worldspeaker.ability.LocalAbilityDecision.Reason.INVALID_INPUT);
        UUID operation = UUID.fromString(id(252));
        long deadline = clock.get() + 100;
        assertEquals(AbilityResultDelivery.Result.INELIGIBLE,
                delivery.deliver(other.handle(), other.expected(), operation, 0, deadline, bytes));
        assertEquals(AbilityResultDelivery.Result.INELIGIBLE,
                delivery.deliver(request.handle(), other.expected(), operation, 0, deadline, bytes));
        current.set(false);
        assertEquals(AbilityResultDelivery.Result.INELIGIBLE,
                delivery.deliver(request.handle(), request.expected(), operation, 0, deadline, bytes));
        current.set(true);
        clock.set(deadline);
        assertEquals(AbilityResultDelivery.Result.INELIGIBLE,
                delivery.deliver(request.handle(), request.expected(), operation, 0, deadline, bytes));
        owner.retire(request.admission().requestIdentity());
        assertEquals(AbilityResultDelivery.Result.INELIGIBLE,
                delivery.deliver(request.handle(), request.expected(), operation, 0, deadline + 100, bytes));
        assertEquals(0, calls.get());
        assertEquals(0, delivery.retainedBytes());
        foreign.retire(other.admission().requestIdentity());
    }

    @Test
    void uncertainDeliveryIsRetainedAndNeverRetriedEvenIfSinkThrowsOrExpiryOccurs() {
        for (boolean throwAfterAccept : new boolean[]{true, false}) {
            AtomicLong clock = new AtomicLong(160_000_000_000L);
            AtomicBoolean current = new AtomicBoolean(true);
            var owner = AbilityRequestAuthority.isolatedOwner(new SimulatedPort(current));
            Admitted request = admit(owner, observePolicy(), clock.get(), 260);
            long deadline = clock.get() + 100;
            var calls = new java.util.concurrent.atomic.AtomicInteger();
            var delivery = AbilityResultDelivery.isolatedForTesting(owner, clock::get, bytes -> {
                calls.incrementAndGet();
                if (throwAfterAccept) throw new IllegalStateException("test-only uncertain handoff");
                clock.set(deadline);
                return AbilityResultDelivery.Receipt.CONFIRMED_HANDOFF;
            }, AbilityResultDelivery.MAX_BYTES);
            UUID operation = UUID.fromString(id(261));
            byte[] bytes = localBytes(org.worldspeaker.ability.LocalAbilityDecision.Reason.EXECUTION_UNAVAILABLE);
            assertEquals(AbilityResultDelivery.Result.UNKNOWN_HANDOFF,
                    delivery.deliver(request.handle(), request.expected(), operation, 0, deadline, bytes));
            assertEquals(AbilityResultDelivery.Disposition.UNKNOWN_HANDOFF,
                    delivery.disposition(request.handle(), operation, 0));
            assertEquals(throwAfterAccept ? AbilityResultDelivery.Result.DUPLICATE : AbilityResultDelivery.Result.INELIGIBLE,
                    delivery.deliver(request.handle(), request.expected(), operation, 0, deadline, bytes));
            current.set(false);
            assertFalse(delivery.retire(request.handle()), "temporary stale facts cannot evict uncertain identity");
            assertEquals(1, calls.get());
            owner.retire(request.admission().requestIdentity());
            assertTrue(delivery.retire(request.handle()));
            assertEquals(0, delivery.retainedBytes());
        }
    }

    @Test
    void deliveryCapacityRefusesWithoutEvictingExistingIdentity() {
        AtomicLong clock = new AtomicLong(170_000_000_000L);
        var owner = AbilityRequestAuthority.isolatedOwner(new SimulatedPort(new AtomicBoolean(true)));
        Admitted request = admit(owner, observePolicy(), clock.get(), 270);
        byte[] bytes = localBytes(org.worldspeaker.ability.LocalAbilityDecision.Reason.INVALID_INPUT);
        long deadline = clock.get() + 100;
        UUID operation = UUID.fromString(id(271));
        var delivery = AbilityResultDelivery.isolatedForTesting(owner, clock::get,
                payload -> AbilityResultDelivery.Receipt.CONFIRMED_HANDOFF, AbilityResultDelivery.MAX_BYTES);
        for (int i = 0; i < 32; i++)
            assertEquals(AbilityResultDelivery.Result.CONFIRMED_HANDOFF,
                    delivery.deliver(request.handle(), request.expected(), operation, i, deadline, bytes));
        int retained = delivery.retainedBytes();
        assertEquals(AbilityResultDelivery.Result.CAPACITY,
                delivery.deliver(request.handle(), request.expected(), operation, 32, deadline, bytes));
        assertEquals(retained, delivery.retainedBytes());
        assertEquals(AbilityResultDelivery.Result.DUPLICATE,
                delivery.deliver(request.handle(), request.expected(), operation, 0, deadline, bytes));
        var byteBound = AbilityResultDelivery.isolatedForTesting(owner, clock::get,
                payload -> AbilityResultDelivery.Receipt.CONFIRMED_HANDOFF, 1024 + bytes.length);
        assertEquals(AbilityResultDelivery.Result.CONFIRMED_HANDOFF,
                byteBound.deliver(request.handle(), request.expected(), operation, 0, deadline, bytes));
        assertEquals(AbilityResultDelivery.Result.CAPACITY,
                byteBound.deliver(request.handle(), request.expected(), operation, 1, deadline, bytes));
        assertEquals(1024 + bytes.length, byteBound.retainedBytes());
        owner.retire(request.admission().requestIdentity());
        assertTrue(delivery.retire(request.handle()));
        assertTrue(byteBound.retire(request.handle()));
    }

    @Test
    void deliveryOwnerCeilingKeepsRetiredMetadataUntilExplicitRelease() {
        AtomicLong clock = new AtomicLong(180_000_000_000L);
        var owner = AbilityRequestAuthority.isolatedOwner(new SimulatedPort(new AtomicBoolean(true)));
        var delivery = AbilityResultDelivery.isolatedForTesting(owner, clock::get,
                payload -> AbilityResultDelivery.Receipt.CONFIRMED_HANDOFF, AbilityResultDelivery.MAX_BYTES);
        byte[] bytes = localBytes(org.worldspeaker.ability.LocalAbilityDecision.Reason.INVALID_INPUT);
        long deadline = clock.get() + 100;
        UUID operation = UUID.fromString(id(280));
        List<Admitted> admitted = new ArrayList<>();
        for (int i = 0; i < 17; i++) {
            var request = admit(owner, observePolicy(), clock.get(), 500 + i);
            admitted.add(request);
            assertEquals(AbilityResultDelivery.Result.CONFIRMED_HANDOFF,
                    delivery.deliver(request.handle(), request.expected(), operation, 0, deadline, bytes));
        }
        assertEquals(17, delivery.retainedOwners());
        var retired = admitted.get(0);
        owner.retire(retired.admission().requestIdentity());
        var next = admit(owner, observePolicy(), clock.get(), 518);
        int retained = delivery.retainedBytes();
        assertEquals(AbilityResultDelivery.Result.CAPACITY,
                delivery.deliver(next.handle(), next.expected(), operation, 0, deadline, bytes));
        assertEquals(retained, delivery.retainedBytes());
        assertTrue(delivery.retire(retired.handle()));
        assertEquals(AbilityResultDelivery.Result.CONFIRMED_HANDOFF,
                delivery.deliver(next.handle(), next.expected(), operation, 0, deadline, bytes));
        for (var request : admitted) {
            owner.retire(request.admission().requestIdentity());
            delivery.retire(request.handle());
        }
        owner.retire(next.admission().requestIdentity());
        assertTrue(delivery.retire(next.handle()));
        assertEquals(0, delivery.retainedOwners());
        assertEquals(0, delivery.retainedBytes());
    }

    @Test
    void deliveryRechecksDeadlineImmediatelyBeforeSink() {
        long now = 190_000_000_000L;
        var owner = AbilityRequestAuthority.isolatedOwner(new SimulatedPort(new AtomicBoolean(true)));
        var request = admit(owner, observePolicy(), now, 530);
        var samples = new java.util.concurrent.atomic.AtomicInteger();
        var sends = new java.util.concurrent.atomic.AtomicInteger();
        var delivery = AbilityResultDelivery.isolatedForTesting(owner,
                () -> samples.incrementAndGet() == 1 ? now : now + 100, payload -> {
                    sends.incrementAndGet();
                    return AbilityResultDelivery.Receipt.CONFIRMED_HANDOFF;
                }, AbilityResultDelivery.MAX_BYTES);
        UUID operation = UUID.fromString(id(531));
        assertEquals(AbilityResultDelivery.Result.INELIGIBLE,
                delivery.deliver(request.handle(), request.expected(), operation, 0, now + 100,
                        localBytes(org.worldspeaker.ability.LocalAbilityDecision.Reason.INVALID_INPUT)));
        assertEquals(0, sends.get());
        assertEquals(AbilityResultDelivery.Disposition.FAILED_BEFORE_HANDOFF,
                delivery.disposition(request.handle(), operation, 0));
        owner.retire(request.admission().requestIdentity());
        assertTrue(delivery.retire(request.handle()));
    }

    @Test
    void isolatedObserveDeliveryEnforcesInclusiveSnapshotAgeAndStrictRequestExpiry() {
        long observed = 200_000_000_000L;
        for (long age : new long[]{-1, 0, 1_999_999_999L, 2_000_000_000L, 2_000_000_001L}) {
            AtomicLong clock = new AtomicLong(observed + age);
            var owner = AbilityRequestAuthority.isolatedOwner(new SimulatedPort(new AtomicBoolean(true)));
            var request = admit(owner, observePolicy(), observed - 1_000_000_000L, 600);
            var calls = new java.util.concurrent.atomic.AtomicInteger();
            var delivery = AbilityResultDelivery.isolatedForTesting(owner, clock::get, bytes -> {
                calls.incrementAndGet();
                return AbilityResultDelivery.Receipt.CONFIRMED_HANDOFF;
            }, AbilityResultDelivery.MAX_BYTES);
            var context = delivery.captureResultContextForTesting(request.handle(), request.expected(),
                    UUID.fromString(id(601)), UUID.fromString(id(602)), UUID.fromString(id(603)),
                    UUID.fromString(REQUESTER), 10, observed, () -> true);
            assertNotNull(context);
            boolean eligible = age >= 0 && age <= 2_000_000_000L;
            long deadline = observed + 3_000_000_000L;
            byte[] bytes = observeResultBytes(request);
            assertEquals(eligible ? AbilityResultDelivery.Result.CONFIRMED_HANDOFF : AbilityResultDelivery.Result.INELIGIBLE,
                    delivery.deliverResult(request.handle(), request.expected(), 0, deadline, bytes, context));
            assertEquals(eligible ? 1 : 0, calls.get());
            clock.set(deadline);
            assertEquals(AbilityResultDelivery.Result.INELIGIBLE,
                    delivery.deliverResult(request.handle(), request.expected(), 1, deadline, bytes, context));
            owner.retire(request.admission().requestIdentity());
            delivery.retire(request.handle());
        }
    }

    @Test
    void observeResultRequiresBoundOwnerIdentityTargetRevisionAndFreshAccessBeforeDeduplication() {
        AtomicLong clock = new AtomicLong(210_000_000_000L);
        AtomicBoolean access = new AtomicBoolean(true);
        var owner = AbilityRequestAuthority.isolatedOwner(new SimulatedPort(new AtomicBoolean(true)));
        var request = admit(owner, observePolicy(), clock.get(), 600);
        var another = admit(owner, observePolicy(), clock.get(), 610);
        var calls = new java.util.concurrent.atomic.AtomicInteger();
        var delivery = AbilityResultDelivery.isolatedForTesting(owner, clock::get, bytes -> {
            calls.incrementAndGet();
            return AbilityResultDelivery.Receipt.CONFIRMED_HANDOFF;
        }, AbilityResultDelivery.MAX_BYTES);
        var context = delivery.captureResultContextForTesting(request.handle(), request.expected(),
                UUID.fromString(id(601)), UUID.fromString(id(602)), UUID.fromString(id(603)),
                UUID.fromString(REQUESTER), 10, clock.get(), access::get);
        byte[] bytes = observeResultBytes(request);
        long deadline = clock.get() + 5_000_000_000L;
        var production = new AbilityResultDelivery(owner, clock::get);
        assertEquals(AbilityResultDelivery.Result.UNAVAILABLE,
                production.deliverResult(request.handle(), request.expected(), 0, deadline, bytes, context));
        assertEquals(0, production.retainedBytes());
        var foreignTracker = AbilityResultDelivery.isolatedForTesting(owner, clock::get,
                ignored -> { fail("foreign context must not hand off"); return null; }, AbilityResultDelivery.MAX_BYTES);
        assertEquals(AbilityResultDelivery.Result.INELIGIBLE,
                foreignTracker.deliverResult(request.handle(), request.expected(), 0, deadline, bytes, context));
        assertEquals(AbilityResultDelivery.Result.INELIGIBLE,
                delivery.deliverResult(another.handle(), another.expected(), 0, deadline, bytes, context));
        for (String field : new String[]{"serverId", "worldId", "characterId", "requestId", "invocationId", "serverEpochId"}) {
            var object = com.google.gson.JsonParser.parseString(new String(bytes, java.nio.charset.StandardCharsets.UTF_8)).getAsJsonObject();
            object.addProperty(field, id(699));
            assertEquals(AbilityResultDelivery.Result.INELIGIBLE,
                    delivery.deliverResult(request.handle(), request.expected(), 0, deadline,
                            object.toString().getBytes(java.nio.charset.StandardCharsets.UTF_8), context), field);
        }
        for (String field : new String[]{"policyRevision", "targetPlayerId", "observedAt"}) {
            var object = com.google.gson.JsonParser.parseString(new String(bytes, java.nio.charset.StandardCharsets.UTF_8)).getAsJsonObject();
            if (field.equals("policyRevision")) object.addProperty(field, 5);
            else if (field.equals("targetPlayerId")) object.getAsJsonObject("facts").addProperty(field, id(699));
            else {
                object.addProperty(field, 11);
                object.getAsJsonObject("facts").addProperty(field, 11);
            }
            assertEquals(AbilityResultDelivery.Result.INELIGIBLE,
                    delivery.deliverResult(request.handle(), request.expected(), 0, deadline,
                            object.toString().getBytes(java.nio.charset.StandardCharsets.UTF_8), context), field);
        }
        assertEquals(0, calls.get());
        assertEquals(AbilityResultDelivery.Result.CONFIRMED_HANDOFF,
                delivery.deliverResult(request.handle(), request.expected(), 0, deadline, bytes, context));
        assertEquals(AbilityResultDelivery.Result.DUPLICATE,
                delivery.deliverResult(request.handle(), request.expected(), 0, deadline, bytes, context));
        var changedFacts = com.google.gson.JsonParser.parseString(
                new String(bytes, java.nio.charset.StandardCharsets.UTF_8)).getAsJsonObject();
        changedFacts.getAsJsonObject("facts").addProperty("health", 19);
        int retained = delivery.retainedBytes();
        assertEquals(AbilityResultDelivery.Result.CONFLICT,
                delivery.deliverResult(request.handle(), request.expected(), 0, deadline,
                        changedFacts.toString().getBytes(java.nio.charset.StandardCharsets.UTF_8), context));
        assertEquals(retained, delivery.retainedBytes());
        access.set(false);
        assertEquals(AbilityResultDelivery.Result.INELIGIBLE,
                delivery.deliverResult(request.handle(), request.expected(), 0, deadline, bytes, context));
        assertEquals(1, calls.get(), "cached result still requires current access and facts");
        owner.retire(request.admission().requestIdentity());
        owner.retire(another.admission().requestIdentity());
        assertTrue(delivery.retire(request.handle()));
    }

    @Test
    void observeResultThatExpiresOrIsCancelledDuringHandoffRemainsUncertain() {
        for (boolean cancel : new boolean[]{false, true}) {
            AtomicLong clock = new AtomicLong(220_000_000_000L);
            var owner = AbilityRequestAuthority.isolatedOwner(new SimulatedPort(new AtomicBoolean(true)));
            var request = admit(owner, observePolicy(), clock.get(), 600);
            var calls = new java.util.concurrent.atomic.AtomicInteger();
            var delivery = AbilityResultDelivery.isolatedForTesting(owner, clock::get, bytes -> {
                calls.incrementAndGet();
                if (cancel) owner.retire(request.admission().requestIdentity());
                else clock.addAndGet(2_000_000_001L);
                return AbilityResultDelivery.Receipt.CONFIRMED_HANDOFF;
            }, AbilityResultDelivery.MAX_BYTES);
            var context = delivery.captureResultContextForTesting(request.handle(), request.expected(),
                    UUID.fromString(id(601)), UUID.fromString(id(602)), UUID.fromString(id(603)),
                    UUID.fromString(REQUESTER), 10, clock.get(), () -> true);
            long deadline = clock.get() + 5_000_000_000L;
            byte[] bytes = observeResultBytes(request);
            assertEquals(AbilityResultDelivery.Result.UNKNOWN_HANDOFF,
                    delivery.deliverResult(request.handle(), request.expected(), 0, deadline, bytes, context));
            assertEquals(AbilityResultDelivery.Disposition.UNKNOWN_HANDOFF,
                    delivery.disposition(request.handle(), UUID.fromString(id(604)), 0));
            assertEquals(AbilityResultDelivery.Result.INELIGIBLE,
                    delivery.deliverResult(request.handle(), request.expected(), 0, deadline, bytes, context));
            assertEquals(1, calls.get());
            owner.retire(request.admission().requestIdentity());
            assertTrue(delivery.retire(request.handle()));
        }
    }

    private static byte[] observeResultBytes(Admitted request) {
        String json = """
                {"serverId":"%s","worldId":"%s","characterId":"%s","requestId":"%s",
                 "invocationId":"%s","abilityId":"worldspeaker.core.observe_player","contractVersion":1,
                 "policyRevision":4,"serverEpochId":"%s","state":"executed","reasonCode":"none",
                 "observedAt":10,"executedAt":null,"retryAfterMs":null,"queryId":"%s",
                 "facts":{"targetPlayerId":"%s","observedAt":10,"health":20.0,"maxHealth":40.0,
                 "dimension":"minecraft:overworld","biome":"minecraft:plains","holdingItem":"minecraft:air"}}
                """.formatted(id(601), id(602), id(603), request.admission().requestId(),
                request.admission().invocationId(), EPOCH, id(604), REQUESTER);
        var value = org.worldspeaker.ability.AbilityResultValidator.validateAbilityResultBytes(
                json.getBytes(java.nio.charset.StandardCharsets.UTF_8));
        assertNotNull(value);
        var emitted = org.worldspeaker.ability.AbilityResultEmitter.encode(value);
        assertNull(emitted.failure());
        return emitted.bytes();
    }

    @Test
    void asynchronousHandoffStaysSubmittedUntilOwnerChecksCompletion() throws Exception {
        AtomicLong clock = new AtomicLong(230_000_000_000L);
        var owner = AbilityRequestAuthority.isolatedOwner(new SimulatedPort(new AtomicBoolean(true)));
        var request = admit(owner, observePolicy(), clock.get(), 600);
        var future = new java.util.concurrent.CompletableFuture<AbilityResultDelivery.Receipt>();
        var sends = new java.util.concurrent.atomic.AtomicInteger();
        Thread ownerThread = Thread.currentThread();
        var delivery = AbilityResultDelivery.isolatedAsyncForTesting(owner, clock::get, bytes -> {
            sends.incrementAndGet();
            return future;
        });
        var context = delivery.captureResultContextForTesting(request.handle(), request.expected(),
                UUID.fromString(id(601)), UUID.fromString(id(602)), UUID.fromString(id(603)),
                UUID.fromString(REQUESTER), 10, clock.get(), () -> {
                    assertSame(ownerThread, Thread.currentThread(), "no authority callback on completion thread");
                    return true;
                });
        byte[] bytes = observeResultBytes(request);
        long deadline = clock.get() + 5_000_000_000L;
        UUID operation = UUID.fromString(id(604));
        assertEquals(AbilityResultDelivery.Result.SUBMITTED,
                delivery.deliverResult(request.handle(), request.expected(), 0, deadline, bytes, context));
        assertEquals(AbilityResultDelivery.Result.DUPLICATE,
                delivery.deliverResult(request.handle(), request.expected(), 0, deadline, bytes, context));
        assertEquals(AbilityResultDelivery.Result.SUBMITTED,
                delivery.completePending(request.handle(), request.expected(), operation, 0));
        Thread completion = new Thread(() -> future.complete(AbilityResultDelivery.Receipt.CONFIRMED_HANDOFF));
        completion.start();
        completion.join(5000);
        assertFalse(completion.isAlive());
        assertEquals(AbilityResultDelivery.Disposition.SUBMITTED,
                delivery.disposition(request.handle(), operation, 0));
        assertEquals(AbilityResultDelivery.Result.CONFIRMED_HANDOFF,
                delivery.completePending(request.handle(), request.expected(), operation, 0));
        assertEquals(AbilityResultDelivery.Result.DUPLICATE,
                delivery.completePending(request.handle(), request.expected(), operation, 0));
        assertEquals(1, sends.get());
        owner.retire(request.admission().requestIdentity());
        assertTrue(delivery.retire(request.handle()));
    }

    @Test
    void asynchronousLossOfEligibilityOrCompletionFailureIsPermanentlyUncertain() {
        for (String failure : new String[]{"cancel", "deadline", "snapshot", "revoke", "generation",
                "exception", "cancelFuture", "unknown"}) {
            AtomicLong clock = new AtomicLong(240_000_000_000L);
            AtomicBoolean access = new AtomicBoolean(true);
            AtomicLong generation = new AtomicLong(1);
            var delegate = new SimulatedPort(new AtomicBoolean(true));
            var port = new AbilityRequestAuthority.ReadOnlyAuthorityGamePort() {
                public boolean isCurrent(AbilityRequestAuthority.Admission admission) {
                    return delegate.isCurrent(admission) && admission.peerGeneration() == generation.get();
                }
                public boolean requesterMatches(AbilityRequestAuthority.Admission admission) {
                    return delegate.requesterMatches(admission);
                }
                public AbilityPolicyResolver.WorldFacts freshFacts(
                        AbilityRequestAuthority.Admission admission, AbilityValidation.Input intent) {
                    return delegate.freshFacts(admission, intent);
                }
            };
            var owner = AbilityRequestAuthority.isolatedOwner(port);
            var request = admit(owner, observePolicy(), clock.get(), 600);
            var future = new java.util.concurrent.CompletableFuture<AbilityResultDelivery.Receipt>();
            var sends = new java.util.concurrent.atomic.AtomicInteger();
            var delivery = AbilityResultDelivery.isolatedAsyncForTesting(owner, clock::get, bytes -> {
                sends.incrementAndGet();
                return future;
            });
            var context = delivery.captureResultContextForTesting(request.handle(), request.expected(),
                    UUID.fromString(id(601)), UUID.fromString(id(602)), UUID.fromString(id(603)),
                    UUID.fromString(REQUESTER), 10, clock.get(), access::get);
            byte[] bytes = observeResultBytes(request);
            long deadline = clock.get() + 5_000_000_000L;
            UUID operation = UUID.fromString(id(604));
            assertEquals(AbilityResultDelivery.Result.SUBMITTED,
                    delivery.deliverResult(request.handle(), request.expected(), 0, deadline, bytes, context));
            switch (failure) {
                case "cancel" -> owner.retire(request.admission().requestIdentity());
                case "deadline" -> clock.set(deadline);
                case "snapshot" -> clock.addAndGet(2_000_000_001L);
                case "revoke" -> access.set(false);
                case "generation" -> generation.incrementAndGet();
                case "exception" -> future.completeExceptionally(new IllegalStateException("uncertain"));
                case "cancelFuture" -> future.cancel(false);
                case "unknown" -> future.complete(AbilityResultDelivery.Receipt.UNKNOWN_HANDOFF);
            }
            assertEquals(AbilityResultDelivery.Result.UNKNOWN_HANDOFF,
                    delivery.completePending(request.handle(), request.expected(), operation, 0), failure);
            future.complete(AbilityResultDelivery.Receipt.CONFIRMED_HANDOFF);
            access.set(true);
            generation.set(1);
            assertEquals(AbilityResultDelivery.Result.UNKNOWN_HANDOFF,
                    delivery.completePending(request.handle(), request.expected(), operation, 0), failure);
            assertEquals(1, sends.get());
            owner.retire(request.admission().requestIdentity());
            assertTrue(delivery.retire(request.handle()));
            assertEquals(0, delivery.retainedBytes());
        }
    }

    private static byte[] localBytes(org.worldspeaker.ability.LocalAbilityDecision.Reason reason) {
        return org.worldspeaker.ability.LocalAbilityDecisionCodec.encode(
                new org.worldspeaker.ability.LocalAbilityDecision(reason, null));
    }

    private static AbilityPolicy observePolicy() {
        return new AbilityPolicy(4, List.of(new AbilityPolicy.Grant("observe-self", "character-test",
                AbilityPolicy.OBSERVE, 1, List.of(REQUESTER), List.of(), List.of("minecraft:overworld"),
                64, false, false, null)), List.of(), "REQUIRED");
    }

    private static AbilityPolicy lightningPolicy() {
        return new AbilityPolicy(4, List.of(new AbilityPolicy.Grant("lightning-self", "character-test",
                AbilityPolicy.LIGHTNING, 1, List.of(REQUESTER), List.of(), List.of("minecraft:overworld"),
                64, true, false, null)), List.of(), "NONE");
    }

    private static Admitted admit(AbilityRequestAuthority.IsolatedOwner owner, AbilityPolicy policy,
                                  long capturedAt, int suffix) {
        return admit(owner, policy, capturedAt, suffix, REQUESTER);
    }

    private static Admitted admit(AbilityRequestAuthority.IsolatedOwner owner, AbilityPolicy policy,
                                  long capturedAt, int suffix, String requester) {
        return admit(owner, policy, capturedAt, suffix, requester, EPOCH, 1, 0, 1);
    }

    private static Admitted admit(AbilityRequestAuthority.IsolatedOwner owner, AbilityPolicy policy,
                                  long capturedAt, int suffix, String requester, String epoch,
                                  long serviceGeneration, long gateGeneration, long peerGeneration) {
        Object requestIdentity = new Object();
        Object invocationIdentity = new Object();
        Object config = new Object();
        Object connection = new Object();
        Object player = new Object();
        Object world = new Object();
        String requestId = id(suffix);
        String invocationId = id(suffix + 100);
        InvocationCapture capture = new InvocationCapture(UUID.fromString(invocationId), UUID.randomUUID(),
                capturedAt, 1_800_000_000_000L + suffix, null, 0, InvocationCapture.Source.SIGNED_CHAT);
        AbilityRequestAuthority.Admission admission = new AbilityRequestAuthority.Admission(requestIdentity,
                invocationIdentity, config, "b".repeat(64), BINDING, policy, policy.revision(), requestId,
                invocationId, requester, requester, epoch, serviceGeneration, gateGeneration, peerGeneration, capturedAt, false,
                InteractionIngress.CaptureProvenance.SYNTHETIC_HARNESS, capture, connection, player, world);
        assertTrue(owner.register(requestIdentity));
        AbilityRequestAuthority.Handle handle = owner.issue(requestIdentity, admission);
        assertNotNull(handle);
        AbilityRequestAuthority.ExpectedContext expected = new AbilityRequestAuthority.ExpectedContext(
                requestIdentity, config, admission.configurationHash(), BINDING, requestId, invocationId,
                requester, requester, epoch, serviceGeneration, gateGeneration, peerGeneration, capturedAt);
        return new Admitted(admission, handle, expected);
    }

    private static String id(int suffix) {
        return "00000000-0000-4000-8000-%012d".formatted(suffix);
    }

    @SafeVarargs
    private static <E extends Enum<E>> EnumSet<E> union(EnumSet<E>... values) {
        EnumSet<E> result = EnumSet.noneOf(values[0].iterator().next().getDeclaringClass());
        for (EnumSet<E> value : values) result.addAll(value);
        return result;
    }

    private record Admitted(AbilityRequestAuthority.Admission admission, AbilityRequestAuthority.Handle handle,
                            AbilityRequestAuthority.ExpectedContext expected) {}

    private static final class SimulatedPort implements AbilityRequestAuthority.ReadOnlyAuthorityGamePort {
        private final AtomicBoolean current;
        private final AtomicLong clock;
        private final AtomicBoolean requesterDimensionAvailable;
        private int livePacketObservations;
        private int freshFactReads;

        private SimulatedPort(AtomicBoolean current) { this(current, null, new AtomicBoolean(true)); }

        private SimulatedPort(AtomicBoolean current, AtomicLong clock) {
            this(current, clock, new AtomicBoolean(true));
        }

        private SimulatedPort(AtomicBoolean current, AtomicLong clock,
                              AtomicBoolean requesterDimensionAvailable) {
            this.current = current;
            this.clock = clock;
            this.requesterDimensionAvailable = requesterDimensionAvailable;
        }

        @Override public boolean isCurrent(AbilityRequestAuthority.Admission admission) {
            if (!current.get() || admission.captureProvenance() !=
                    InteractionIngress.CaptureProvenance.SYNTHETIC_HARNESS || admission.liveOrigin()) return false;
            if (clock == null) return true;
            try {
                long age = Math.subtractExact(clock.get(), admission.capturedAtNanos());
                return age >= 0 && age < TimeUnit.SECONDS.toNanos(15);
            } catch (ArithmeticException ambiguous) {
                return false;
            }
        }

        @Override public boolean requesterMatches(AbilityRequestAuthority.Admission admission) {
            if (admission.liveOrigin() || admission.captureProvenance() !=
                    InteractionIngress.CaptureProvenance.SYNTHETIC_HARNESS) {
                livePacketObservations++;
                return false;
            }
            return isCurrent(admission);
        }

        @Override public AbilityPolicyResolver.WorldFacts freshFacts(
                AbilityRequestAuthority.Admission admission, AbilityValidation.Input intent) {
            if (!isCurrent(admission) || intent == null) return null;
            freshFactReads++;
            return new AbilityPolicyResolver.WorldFacts(true, true, true, true, intent.targetPlayerId(),
                    true, true, true, true,
                    requesterDimensionAvailable.get() ? "minecraft:overworld" : null, "minecraft:overworld",
                    new AbilityPolicyResolver.Position(0, 64, 0), new AbilityPolicyResolver.Position(0, 64, 0),
                    new AbilityPolicyResolver.Border(-100, 100, -100, 100), true, true, true);
        }
    }
}
