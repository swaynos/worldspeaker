package org.worldspeaker.ability;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Base64;
import java.util.concurrent.TimeUnit;

import static org.junit.jupiter.api.Assertions.*;

class LocalAbilityDecisionCodecTest {
    @TempDir Path directory;

    @Test
    void actualJavaEncodingAndMalformedBytesHaveIdenticalTypeScriptDispositions() throws Exception {
        JsonArray cases = new JsonArray();
        for (var reason : LocalAbilityDecision.Reason.values()) {
            var decision = new LocalAbilityDecision(reason, null);
            byte[] encoded = LocalAbilityDecisionCodec.encode(decision);
            assertEquals(decision, LocalAbilityDecisionCodec.decode(encoded));
            assertTrue(encoded.length < 160, "closed type has a fixed small maximum encoding");
            add(cases, reason.name(), encoded, true);
            String json = new String(encoded, StandardCharsets.UTF_8);
            for (String retry : new String[]{"0", "30000", "-1", "30001", "true", "\"0\"",
                    "[]", "{}", "0.00000000000000000001", "30000.000000000000001"}) {
                boolean accepted = reason == LocalAbilityDecision.Reason.RATE_LIMITED &&
                        (retry.equals("0") || retry.equals("30000"));
                add(cases, reason + " retry " + retry, json.replace("\"retryAfterMs\":null",
                        "\"retryAfterMs\":" + retry), accepted);
            }
        }
        for (long retry : new long[]{0, 30_000}) {
            var value = new LocalAbilityDecision(LocalAbilityDecision.Reason.RATE_LIMITED, retry);
            add(cases, "encoded rate " + retry, LocalAbilityDecisionCodec.encode(value), true);
        }
        String valid = new String(LocalAbilityDecisionCodec.encode(
                new LocalAbilityDecision(LocalAbilityDecision.Reason.RATE_LIMITED, null)), StandardCharsets.UTF_8);
        for (String forbidden : new String[]{"none", "execution_failed", "outcome_unknown", "RATE_LIMITED", "unknown"})
            add(cases, "forbidden reason " + forbidden, valid.replace("rate_limited", forbidden), false);
        for (String field : new String[]{"kind", "status", "reasonCode", "retryAfterMs"}) {
            var object = com.google.gson.JsonParser.parseString(valid).getAsJsonObject();
            object.remove(field);
            add(cases, "missing " + field, object.toString(), false);
            add(cases, "duplicate " + field, valid.substring(0, valid.length() - 1) +
                    ",\"" + field + "\":null}", false);
        }
        add(cases, "unknown authority", valid.replace("}", ",\"requestId\":\"forged\"}"), false);
        add(cases, "executed status", valid.replace("\"rejected\"", "\"executed\""), false);
        add(cases, "wrong kind", valid.replace("local_validation_decision", "ability.result"), false);
        add(cases, "reason array", valid.replace("\"rate_limited\"", "[\"rate_limited\"]"), false);
        add(cases, "UTF8 unknown field", valid.replace("}", ",\"秘密\":\"😀\"}"), false);
        add(cases, "escaped duplicate", valid.replace("}", ",\"\\u0073tatus\":\"rejected\"}"), false);
        add(cases, "BOM", "\ufeff" + valid, false);
        add(cases, "malformed UTF8", new byte[]{(byte) 0xc3, 0x28}, false);
        add(cases, "empty", new byte[0], false);
        add(cases, "depth limit", "[".repeat(9) + "null" + "]".repeat(9), false);
        add(cases, "exact byte limit", valid + " ".repeat(4096 - valid.length()), true);
        add(cases, "over byte limit", valid + " ".repeat(4097 - valid.length()), false);
        add(cases, "mathematical integer", valid.replace("null", "3e4"), true);
        assertNull(LocalAbilityDecisionCodec.decode(null));
        assertThrows(IllegalArgumentException.class, () -> LocalAbilityDecisionCodec.encode(null));

        Path input = directory.resolve("cases.json");
        Path output = directory.resolve("parity.txt");
        Files.writeString(input, cases.toString());
        Process child = new ProcessBuilder("node", "tools/abilities/local-decision-parity.mjs", input.toString())
                .redirectErrorStream(true).redirectOutput(output.toFile()).start();
        try {
            assertTrue(child.waitFor(20, TimeUnit.SECONDS), "local-decision parity timeout");
            assertTrue(Files.size(output) <= 8192);
            String report = Files.readString(output);
            assertEquals(0, child.exitValue(), report);
            assertEquals("JAVA_TS_LOCAL_DECISION_PARITY_PASS " + cases.size(), report.trim());
            System.out.println(report.trim());
        } finally {
            if (child.isAlive()) {
                child.destroyForcibly();
                assertTrue(child.waitFor(5, TimeUnit.SECONDS));
            }
        }
    }

    private static void add(JsonArray cases, String name, String json, boolean accepted) {
        add(cases, name, json.getBytes(StandardCharsets.UTF_8), accepted);
    }

    private static void add(JsonArray cases, String name, byte[] bytes, boolean accepted) {
        assertEquals(accepted, LocalAbilityDecisionCodec.decode(bytes) != null, name);
        JsonObject item = new JsonObject();
        item.addProperty("name", name);
        item.addProperty("bytes", Base64.getEncoder().encodeToString(bytes));
        item.addProperty("accepted", accepted);
        cases.add(item);
    }
}
