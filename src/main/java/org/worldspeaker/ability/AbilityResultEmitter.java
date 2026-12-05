package org.worldspeaker.ability;

import java.nio.charset.StandardCharsets;
import java.util.UUID;

import static org.worldspeaker.ability.AbilityResultValidator.*;

/**
 * Pure bounded encoding of validated values. Encoding does not establish truth,
 * execution, identity authority, publication eligibility, or delivery.
 */
public final class AbilityResultEmitter {
    private AbilityResultEmitter() {}

    public enum EncodingFailure { INVALID_VALUE, SIZE_LIMIT, DEPTH_LIMIT }

    public static final class Encoding {
        private final byte[] bytes;
        private final EncodingFailure failure;
        private Encoding(byte[] bytes, EncodingFailure failure) {
            this.bytes = bytes;
            this.failure = failure;
        }
        public byte[] bytes() { return bytes == null ? null : bytes.clone(); }
        public EncodingFailure failure() { return failure; }
    }

    public static Encoding encode(AbilityResult result) {
        if (result == null) return new Encoding(null, EncodingFailure.INVALID_VALUE);
        try {
            Output out = new Output();
            OutcomeIdentity i = result.identity();
            out.add("{");
            out.field("serverId", i.serverId());
            out.field("worldId", i.worldId());
            out.field("characterId", i.characterId());
            out.field("requestId", i.requestId());
            out.field("invocationId", i.invocationId());
            out.field("abilityId", i.abilityId().wire());
            out.field("contractVersion", i.contractVersion());
            out.field("policyRevision", i.policyRevision());
            out.field("serverEpochId", i.serverEpochId());
            out.field("state", i.state().wire());
            out.field("reasonCode", i.reasonCode().wire());
            out.field("observedAt", i.observedAt());
            out.field("executedAt", i.executedAt());
            out.field("retryAfterMs", i.retryAfterMs());
            if (result instanceof ObservePlayerResult observe) out.field("queryId", observe.queryId());
            else out.field("actionId", ((StrikeLightningResult) result).actionId());
            out.add("\"facts\":");
            if (result.facts() == null) {
                out.add("null");
            } else if (result.facts() instanceof ObserveFacts facts) {
                out.add("{");
                out.field("targetPlayerId", facts.targetPlayerId());
                out.field("observedAt", facts.observedAt());
                out.field("health", facts.health());
                out.field("maxHealth", facts.maxHealth());
                out.field("dimension", facts.dimension());
                out.field("biome", facts.biome());
                out.add("\"holdingItem\":");
                out.value(facts.holdingItem());
                out.add("}");
            } else {
                LightningFacts facts = (LightningFacts) result.facts();
                out.add("{");
                out.field("actionId", facts.actionId());
                out.field("targetPlayerId", facts.targetPlayerId());
                out.field("dimension", facts.dimension());
                out.field("executedAt", facts.executedAt());
                out.field("visualOnly", facts.visualOnly());
                out.add("\"coordinates\":");
                if (facts.coordinates() == null) out.add("null");
                else {
                    BlockPosition p = facts.coordinates();
                    out.add("[" + p.x() + "," + p.y() + "," + p.z() + "]");
                }
                out.add(",\"steps\":[");
                if (facts.steps().size() > 2) return new Encoding(null, EncodingFailure.INVALID_VALUE);
                for (int n = 0; n < facts.steps().size(); n++) {
                    if (n > 0) out.add(",");
                    LightningStep step = facts.steps().get(n);
                    out.add("{");
                    out.field("kind", step instanceof PresentationStep ? "presentation" : "damage");
                    if (step instanceof DamageStep damage) {
                        out.field("healthRemoved", damage.healthRemoved());
                        out.field("absorptionRemoved", damage.absorptionRemoved());
                        out.field("damageDisposition", damage.damageDisposition() == null
                                ? null : damage.damageDisposition().wire());
                    }
                    out.add("\"state\":");
                    out.value(step.state().wire());
                    out.add("}");
                }
                out.add("]}");
            }
            out.add("}");
            byte[] bytes = out.text.toString().getBytes(StandardCharsets.UTF_8);
            if (validateAbilityResultBytes(bytes) == null) return new Encoding(null, EncodingFailure.INVALID_VALUE);
            return new Encoding(bytes, null);
        } catch (LimitExceeded limit) {
            return new Encoding(null, EncodingFailure.SIZE_LIMIT);
        } catch (IllegalArgumentException | NullPointerException invalid) {
            return new Encoding(null, EncodingFailure.INVALID_VALUE);
        }
    }

    // Fixed typed traversal: depth <= 4, fewer than 128 nodes, no arbitrary tree,
    // maps, reflection, or caller callbacks. ASCII escaping makes byte accounting exact.
    private static final class Output {
        private final StringBuilder text = new StringBuilder();
        void add(String ascii) {
            if (ascii.length() > AbilityCatalogue.MAX_RESULT_BYTES - text.length()) throw new LimitExceeded();
            text.append(ascii);
        }
        void field(String name, Object value) {
            add("\"" + name + "\":");
            value(value);
            add(",");
        }
        void value(Object value) {
            if (value == null) { add("null"); return; }
            if (value instanceof String string) { string(string); return; }
            if (value instanceof UUID uuid) { string(uuid.toString()); return; }
            if (value instanceof Float number) {
                if (!Float.isFinite(number)) throw new IllegalArgumentException();
                add(Float.toString(number));
                return;
            }
            if (value instanceof Long number) { add(Long.toString(number)); return; }
            if (value instanceof Integer number) { add(Integer.toString(number)); return; }
            if (value instanceof Boolean bool) { add(bool ? "true" : "false"); return; }
            throw new IllegalArgumentException();
        }
        void string(String value) {
            add("\"");
            for (int n = 0; n < value.length(); n++) {
                char c = value.charAt(n);
                if (c == '"' || c == '\\') add("\\" + c);
                else if (c < 0x20 || c > 0x7e) {
                    add("\\u");
                    for (int shift = 12; shift >= 0; shift -= 4)
                        add(String.valueOf("0123456789abcdef".charAt((c >>> shift) & 15)));
                } else add(String.valueOf(c));
            }
            add("\"");
        }
    }

    private static final class LimitExceeded extends RuntimeException {}
}
