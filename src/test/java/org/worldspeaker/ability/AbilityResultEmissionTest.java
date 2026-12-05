package org.worldspeaker.ability;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Base64;
import java.util.HashSet;
import java.util.concurrent.TimeUnit;

import static org.junit.jupiter.api.Assertions.*;

class AbilityResultEmissionTest {
    @TempDir Path directory;

    @Test
    void actualEmitterRoundTripsEverySyntheticStateAndReasonThroughProductionTypeScript() throws Exception {
        JsonObject corpus = JsonParser.parseString(Files.readString(
                Path.of("compatibility/ability-results-v1-corpus.json"))).getAsJsonObject();
        JsonArray pairs = new JsonArray();
        var states = new HashSet<String>();
        var reasons = new HashSet<String>();
        String observeTemplate = null;
        for (var item : corpus.getAsJsonArray("positiveCases")) {
            JsonObject entry = item.getAsJsonObject();
            String tail = entry.get("tail").getAsString();
            for (var fact : corpus.getAsJsonObject("facts").entrySet())
                tail = tail.replace("{{" + fact.getKey() + "}}", fact.getValue().getAsString());
            byte[] source = (corpus.get("prefix").getAsString() + tail).getBytes(StandardCharsets.UTF_8);
            var value = AbilityResultValidator.validateAbilityResultBytes(source);
            assertNotNull(value, entry.get("name").getAsString());
            if (value instanceof AbilityResultValidator.ObservePlayerResult observe && observe.facts() != null)
                observeTemplate = new String(source, StandardCharsets.UTF_8);
            var encoded = AbilityResultEmitter.encode(value);
            assertNull(encoded.failure());
            byte[] bytes = encoded.bytes();
            assertTrue(bytes.length <= AbilityCatalogue.MAX_RESULT_BYTES);
            var decoded = AbilityResultValidator.validateAbilityResultBytes(bytes);
            assertNotNull(decoded);
            assertEquals(value.identity(), decoded.identity());
            assertEquals(value.facts(), decoded.facts());
            assertArrayEquals(bytes, AbilityResultEmitter.encode(decoded).bytes(), "canonical output is stable");
            byte[] attemptedMutation = encoded.bytes();
            attemptedMutation[0] = 0;
            assertArrayEquals(bytes, encoded.bytes(), "caller cannot mutate retained encoded content");
            states.add(value.identity().state().wire());
            reasons.add(value.identity().reasonCode().wire());
            JsonObject pair = new JsonObject();
            pair.addProperty("source", Base64.getEncoder().encodeToString(source));
            pair.addProperty("emitted", Base64.getEncoder().encodeToString(bytes));
            pairs.add(pair);
        }
        assertEquals(9, states.size());
        assertEquals(17, reasons.size());
        assertNotNull(observeTemplate);
        JsonObject numbers = JsonParser.parseString(Files.readString(
                Path.of("compatibility/ability-numbers-v1-corpus.json"))).getAsJsonObject();
        for (var item : numbers.getAsJsonArray("float32Serializations")) {
            JsonObject vector = item.getAsJsonObject();
            int bits = (int) Long.parseLong(vector.get("bits").getAsString(), 16);
            if (Float.intBitsToFloat(bits) < 0) continue; // negative health is outside the contract
            for (String form : new String[]{"javaText", "nodeJsonText"}) {
                String token = vector.get(form).getAsString();
                String raw = observeTemplate.replaceAll("\"health\"\\s*:\\s*[-+0-9.eE]+", "\"health\":" + token)
                        .replaceAll("\"maxHealth\"\\s*:\\s*[-+0-9.eE]+", "\"maxHealth\":3.4028235E38");
                byte[] source = raw.getBytes(StandardCharsets.UTF_8);
                var value = (AbilityResultValidator.ObservePlayerResult)
                        AbilityResultValidator.validateAbilityResultBytes(source);
                assertNotNull(value, vector.get("name") + " " + form);
                int expectedBits = bits == 0x80000000 && form.equals("nodeJsonText") ? 0 : bits;
                assertEquals(expectedBits, Float.floatToRawIntBits(value.facts().health()));
                var encoded = AbilityResultEmitter.encode(value);
                assertNull(encoded.failure());
                var decoded = (AbilityResultValidator.ObservePlayerResult)
                        AbilityResultValidator.validateAbilityResultBytes(encoded.bytes());
                assertEquals(expectedBits, Float.floatToRawIntBits(decoded.facts().health()));
                assertEquals(Float.floatToRawIntBits(Float.MAX_VALUE),
                        Float.floatToRawIntBits(decoded.facts().maxHealth()));
                JsonObject pair = new JsonObject();
                pair.addProperty("source", Base64.getEncoder().encodeToString(source));
                pair.addProperty("emitted", Base64.getEncoder().encodeToString(encoded.bytes()));
                pairs.add(pair);
            }
        }
        Path input = directory.resolve("pairs.json");
        Path output = directory.resolve("node-output.txt");
        Files.writeString(input, pairs.toString());
        Process child = new ProcessBuilder("node", "tools/abilities/ability-result-parity.mjs", input.toString())
                .redirectErrorStream(true).redirectOutput(output.toFile()).start();
        try {
            assertTrue(child.waitFor(20, TimeUnit.SECONDS), "bounded parity child timed out");
            assertTrue(Files.size(output) <= 8192, "unexpected parity diagnostic size");
            String diagnostic = Files.readString(output);
            assertEquals(0, child.exitValue(), diagnostic);
            assertEquals("JAVA_TS_EMISSION_PARITY_PASS " + pairs.size(), diagnostic.trim());
            System.out.println(diagnostic.trim());
        } finally {
            if (child.isAlive()) {
                child.destroyForcibly();
                assertTrue(child.waitFor(5, TimeUnit.SECONDS));
            }
        }
    }

    @Test
    void nullInputIsAnEncodingFailureNotAnExecutionOutcome() {
        var encoded = AbilityResultEmitter.encode(null);
        assertEquals(AbilityResultEmitter.EncodingFailure.INVALID_VALUE, encoded.failure());
        assertNull(encoded.bytes());
    }
}
