package org.worldspeaker.integration;

import com.google.gson.JsonObject;
import org.junit.jupiter.api.Test;
import org.worldspeaker.bootstrap.AttributedEvent;
import org.worldspeaker.bootstrap.ConversationProgress;
import org.worldspeaker.bootstrap.VanillaDialogue;
import org.worldspeaker.compat.ConfiguredBinding;

import java.math.BigDecimal;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.UUID;

import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.junit.jupiter.api.Assertions.assertArrayEquals;

/** Cross-language fixtures are exact Gson wire bytes, never JS-reserialized objects. */
class AuthenticatedPublicWireFixtureTest {
    private static final ConfiguredBinding BINDING = new ConfiguredBinding(
            "server-channel-transport-test", "world-channel-transport-test",
            "character-channel-transport-test", "agent-channel-transport-test");
    private static final String PLAYER = id(41);
    private static final String REQUEST = id(71);
    private static final String INVOCATION = id(72);
    private static final Path OUTPUT = Path.of("build/fixtures/authenticated-public");

    @Test
    void emitProductionFramesAndExplicitNumericSerializerStressVariants() throws Exception {
        Files.createDirectories(OUTPUT);
        JsonObject request = request(REQUEST, INVOCATION, id(73), "Café 漢字 😀 <&> \"quoted\" \\slash \u2028line \u2029end");
        write("request.json", request);
        write("request-next.json", request(id(81), id(82), id(83), "What did the server report?"));
        // ASCII baseline remains useful for diagnosing a host serialization guard.
        write("request-ascii.json", request(id(91), id(92), id(93), "Exact Java baseline"));

        // Root inventory/order matches BoundCompanionClient.sendDialogueAcknowledgement.
        JsonObject ack = new JsonObject();
        ack.addProperty("type", "dialogue.ack");
        ack.addProperty("protocol", DialogueEnvelope.PROTOCOL);
        ack.addProperty("requestId", REQUEST);
        ack.addProperty("invocationId", INVOCATION);
        ack.addProperty("playerId", PLAYER);
        ack.add("acknowledgement", DialogueEnvelope.acknowledgement(
                id(74), VanillaDialogue.renderCharacterLine("Archivist", "Café \"received\" \\ <&> 漢字"),
                1_729_500_000_001L, 1_234_567_890_123_456_790L, PLAYER));
        write("ack.json", ack);
        JsonObject progress = DialogueEnvelope.progress(REQUEST, INVOCATION,
                new ConversationProgress.DialogueProgress(id(75),
                        VanillaDialogue.renderCharacterLine("Archivist", "Still awaiting Café \"answer\" \\ 漢字"),
                        1_729_500_000_002L, 1_234_567_890_123_456_791L, PLAYER,
                        ConversationProgress.Phase.AWAITING_ANSWER));
        DialogueEnvelope.validateProgressFrame(progress);
        write("progress.json", progress);

        // Current production constructors emit longs, not these representations.
        // These explicitly labeled variants probe valid numeric wire spellings;
        // they must never be described as unchanged production-constructor bytes.
        JsonObject decimal = request.deepCopy();
        decimal.getAsJsonObject("event").addProperty("occurredAtUnixMillis", new BigDecimal("1729500000000.0"));
        DialogueEnvelope.validateRequest(decimal, PLAYER, BINDING);
        write("request-decimal-stress.json", decimal);
        JsonObject exponent = request.deepCopy();
        exponent.getAsJsonObject("event").addProperty("occurredAtUnixMillis", new BigDecimal("1.7295E+12"));
        DialogueEnvelope.validateRequest(exponent, PLAYER, BINDING);
        write("request-exponent-stress.json", exponent);
        assertTrue(request.toString().contains("\\u2028"), "Gson escapes the Java line separator on the wire");
        assertTrue(exponent.toString().contains("1.7295E+12"));
    }

    private static JsonObject request(String request, String invocation, String event, String text) {
        AttributedEvent captured = new AttributedEvent(BINDING.serverId(), BINDING.worldId(),
                BINDING.characterId(), BINDING.agentId(), UUID.fromString(event), UUID.fromString(id(76)),
                1_729_500_000_000L, 1_234_567_890_123_456_789L, "live", "command",
                UUID.fromString(PLAYER), "PlayerA", "minecraft:overworld", text);
        JsonObject frame = DialogueEnvelope.request(request, invocation, captured, id(77), null, null);
        DialogueEnvelope.validateRequest(frame, PLAYER, BINDING);
        return frame;
    }

    private static void write(String name, JsonObject frame) throws Exception {
        // BoundCompanionClient.enqueueOutbound uses exactly frame.toString().
        Files.writeString(OUTPUT.resolve(name), frame.toString(), StandardCharsets.UTF_8);
        assertArrayEquals(frame.toString().getBytes(StandardCharsets.UTF_8),
                // A source fixture can have one terminal LF; it is not part of the WebSocket frame.
                Files.readString(Path.of("companion/src/test/fixtures/java-public").resolve(name), StandardCharsets.UTF_8)
                        .replaceFirst("\\n\\z", "").getBytes(StandardCharsets.UTF_8),
                "checked-in companion fixture must match the exact Java serializer output: " + name);
    }

    private static String id(int suffix) {
        return "00000000-0000-4000-8000-%012d".formatted(suffix);
    }
}
