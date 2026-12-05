package org.worldspeaker.ability;

/** A local refusal value, never an authoritative query/action outcome or execution permit. */
public record LocalAbilityDecision(Reason reason, Long retryAfterMs) {
    public enum Reason {
        INVALID_INPUT, UNSUPPORTED_CONTRACT, UNSUPPORTED_STATE, PERMISSION_DENIED,
        TARGET_UNAVAILABLE, OUT_OF_SCOPE, PROTECTED_AREA, STALE_CONTEXT, RATE_LIMITED,
        CONCURRENCY_LIMITED, DEADLINE_EXPIRED, CANCELLED, STORAGE_UNAVAILABLE,
        EXECUTION_UNAVAILABLE
    }

    public LocalAbilityDecision {
        if (reason == null || retryAfterMs != null &&
                (reason != Reason.RATE_LIMITED || retryAfterMs < 0 || retryAfterMs > 30_000)) {
            throw new IllegalArgumentException("invalid local ability decision");
        }
    }

    public String kind() { return "local_validation_decision"; }
    public String status() { return "rejected"; }

    public static LocalAbilityDecision fromGate(AbilityExecutionGate.Decision decision) {
        if (decision == null) throw new IllegalArgumentException("missing gate decision");
        Reason reason = switch (decision.reason()) {
            case PERMISSION_DENIED -> Reason.PERMISSION_DENIED;
            case STALE_CONTEXT -> Reason.STALE_CONTEXT;
            case RATE_LIMITED -> Reason.RATE_LIMITED;
            case CONCURRENCY_LIMITED -> Reason.CONCURRENCY_LIMITED;
            case DEADLINE_EXPIRED -> Reason.DEADLINE_EXPIRED;
            case CANCELLED -> Reason.CANCELLED;
            case EXECUTION_UNAVAILABLE -> Reason.EXECUTION_UNAVAILABLE;
        };
        return new LocalAbilityDecision(reason, decision.retryAfterMillis());
    }
}
