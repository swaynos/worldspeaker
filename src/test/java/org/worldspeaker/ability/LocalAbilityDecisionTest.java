package org.worldspeaker.ability;

import org.junit.jupiter.api.Test;
import static org.junit.jupiter.api.Assertions.*;

class LocalAbilityDecisionTest {
    @Test
    void reasonSetIsClosedAndOnlyRateLimitsCarryBoundedRetry() {
        assertEquals(14, LocalAbilityDecision.Reason.values().length);
        for (var reason : LocalAbilityDecision.Reason.values()) {
            var decision = new LocalAbilityDecision(reason, null);
            assertEquals("local_validation_decision", decision.kind());
            assertEquals("rejected", decision.status());
            for (long retry : new long[]{-1, 0, 30_000, 30_001}) {
                if (reason == LocalAbilityDecision.Reason.RATE_LIMITED && retry >= 0 && retry <= 30_000)
                    assertEquals(retry, new LocalAbilityDecision(reason, retry).retryAfterMs());
                else assertThrows(IllegalArgumentException.class, () -> new LocalAbilityDecision(reason, retry));
            }
        }
        assertThrows(IllegalArgumentException.class, () -> new LocalAbilityDecision(null, null));
        for (String forbidden : new String[]{"NONE", "EXECUTION_FAILED", "OUTCOME_UNKNOWN"})
            assertThrows(IllegalArgumentException.class, () -> LocalAbilityDecision.Reason.valueOf(forbidden));
    }

    @Test
    void gateMappingPreservesRefusalAndKnownWaitWithoutExecutionFacts() {
        for (var reason : AbilityExecutionGate.Reason.values()) {
            Long retry = reason == AbilityExecutionGate.Reason.RATE_LIMITED ? 123L : null;
            var gate = new AbilityExecutionGate.Decision(AbilityExecutionGate.State.REJECTED, reason, false, retry);
            var local = LocalAbilityDecision.fromGate(gate);
            assertEquals(reason.name(), local.reason().name());
            assertEquals(retry, local.retryAfterMs());
        }
        assertThrows(IllegalArgumentException.class, () -> LocalAbilityDecision.fromGate(null));
    }
}
