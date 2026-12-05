package org.worldspeaker.ability;

import org.worldspeaker.integration.StrictJsonParser;
import java.nio.ByteBuffer;
import java.nio.charset.CodingErrorAction;
import java.nio.charset.StandardCharsets;
import java.util.Locale;
import java.util.Set;

/** Closed value codec only. Decoding does not create trusted owner correlation. */
public final class LocalAbilityDecisionCodec {
    private static final Set<String> FIELDS = Set.of("kind", "status", "reasonCode", "retryAfterMs");
    private LocalAbilityDecisionCodec() {}

    public static byte[] encode(LocalAbilityDecision decision) {
        if (decision == null) throw new IllegalArgumentException("missing local decision");
        // All strings are closed constants or enum names; the only number is bounded by the type.
        String json = "{\"kind\":\"local_validation_decision\",\"status\":\"rejected\",\"reasonCode\":\"" +
                decision.reason().name().toLowerCase(Locale.ROOT) + "\",\"retryAfterMs\":" +
                (decision.retryAfterMs() == null ? "null" : Long.toString(decision.retryAfterMs())) + "}";
        byte[] bytes = json.getBytes(StandardCharsets.UTF_8);
        if (bytes.length > AbilityCatalogue.MAX_RESULT_BYTES || decode(bytes) == null)
            throw new IllegalArgumentException("invalid local decision encoding");
        return bytes;
    }

    public static LocalAbilityDecision decode(byte[] bytes) {
        if (bytes == null || bytes.length == 0 || bytes.length > AbilityCatalogue.MAX_RESULT_BYTES) return null;
        try {
            String text = StandardCharsets.UTF_8.newDecoder().onMalformedInput(CodingErrorAction.REPORT)
                    .onUnmappableCharacter(CodingErrorAction.REPORT).decode(ByteBuffer.wrap(bytes)).toString();
            if (text.startsWith("\ufeff")) return null;
            var value = StrictJsonParser.parseWithNumberTokens(text, AbilityCatalogue.MAX_JSON_DEPTH).value();
            if (!value.isJsonObject()) return null;
            var object = value.getAsJsonObject();
            if (!object.keySet().equals(FIELDS)) return null;
            for (String key : new String[]{"kind", "status", "reasonCode"})
                if (!object.get(key).isJsonPrimitive() || !object.getAsJsonPrimitive(key).isString()) return null;
            if (!object.get("kind").getAsString().equals("local_validation_decision") ||
                    !object.get("status").getAsString().equals("rejected")) return null;
            String rawReason = object.get("reasonCode").getAsString();
            var reason = LocalAbilityDecision.Reason.valueOf(rawReason.toUpperCase(Locale.ROOT));
            if (!rawReason.equals(reason.name().toLowerCase(Locale.ROOT))) return null;
            Long retry = null;
            var rawRetry = object.get("retryAfterMs");
            if (!rawRetry.isJsonNull()) {
                if (!rawRetry.isJsonPrimitive() || !rawRetry.getAsJsonPrimitive().isNumber()) return null;
                retry = rawRetry.getAsBigDecimal().longValueExact();
            }
            return new LocalAbilityDecision(reason, retry);
        } catch (RuntimeException | java.nio.charset.CharacterCodingException invalid) {
            return null;
        }
    }
}
