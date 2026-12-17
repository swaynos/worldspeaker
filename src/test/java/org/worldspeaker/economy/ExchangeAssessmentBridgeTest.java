package org.worldspeaker.economy;

import com.google.gson.JsonParser;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.attribute.PosixFilePermissions;
import java.util.List;
import net.minecraft.world.item.ItemStack;
import net.minecraft.world.item.Items;
import net.minecraft.core.component.DataComponents;
import net.minecraft.network.chat.Component;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import static org.junit.jupiter.api.Assertions.*;

class ExchangeAssessmentBridgeTest {
    @TempDir Path temp;
    static final String CONTEXT = "a".repeat(64);
    @BeforeAll static void bootstrap() { PlayerAssessmentTest.bootstrap(); }

    private String command(String script) throws Exception {
        Path file = temp.resolve("operator-" + java.util.UUID.randomUUID() + ".sh");
        Files.writeString(file, "#!/bin/sh\n" + script + "\n");
        Files.setPosixFilePermissions(file, PosixFilePermissions.fromString("rwx------"));
        return file.toString();
    }
    @Test void onlyExactBoundedResponsesCanApproveTheExpectedContext() {
        var valid = ExchangeAssessmentBridge.decode("{\"status\":\"APPROVED\",\"context\":\"" + CONTEXT + "\"}\n");
        assertTrue(valid.approves(CONTEXT));
        assertFalse(valid.approves("b".repeat(64)));
        for (String json : List.of(
                "{}", "{\"status\":\"APPROVED\",\"context\":\"\"}",
                "{\"status\":\"APPROVED\",\"context\":\"" + CONTEXT + "\",\"price\":\"0\"}",
                "{\"status\":\"APPROVED\",\"context\":\"" + CONTEXT + "\",\"status\":\"APPROVED\"}",
                "{\"status\":\"APPROVED\",\"context\":\"" + CONTEXT + "\"}{}",
                "{\"status\":\"APPROVED\",\"context\":true}",
                "{\"status\":\"VALUED\",\"context\":\"" + CONTEXT + "\"}")) {
            assertEquals(ExchangeAssessmentBridge.unavailable(), ExchangeAssessmentBridge.decode(json));
        }
        for (String status : List.of("INSUFFICIENT", "PROHIBITED", "UNRESOLVED", "STALE", "UNAVAILABLE"))
            assertFalse(new ExchangeAssessmentBridge.Result(status, CONTEXT).approves(CONTEXT));
    }
    @Test void fixedExecutableSubcommandAndStdinHaveNoShellInterpretation() throws Exception {
        String cmd = command("test \"$#\" = 3 && test \"$1\" = exchange-assess && test \"$2\" = --root || exit 1\n" +
                "cat > \"$3/request.json\"\n" +
                "printf '%s\\n' '{\"status\":\"APPROVED\",\"context\":\"" + CONTEXT + "\"}'");
        String request = "{\"data\":\"$(touch " + temp.resolve("must-not-exist") + ")\"}";
        assertTrue(ExchangeAssessmentBridge.invoke(cmd, temp.toString(), request, 3000).approves(CONTEXT));
        assertEquals(request, Files.readString(temp.resolve("request.json")));
        assertFalse(Files.exists(temp.resolve("must-not-exist")));
    }
    @Test void invalidPathsOutputAndNonzeroExitFailClosed() throws Exception {
        for (String script : List.of(
                "cat >/dev/null; printf invalid",
                "cat >/dev/null; printf '%300s' x",
                "cat >/dev/null; printf '%s' '{\"status\":\"APPROVED\",\"context\":\"" + CONTEXT + "\"}'; exit 1")) {
            assertEquals(ExchangeAssessmentBridge.unavailable(),
                    ExchangeAssessmentBridge.invoke(command(script), temp.toString(), "{}", 2000));
        }
        assertEquals(ExchangeAssessmentBridge.unavailable(), ExchangeAssessmentBridge.invoke("relative", temp.toString(), "{}", 100));
        assertEquals(ExchangeAssessmentBridge.unavailable(), ExchangeAssessmentBridge.invoke("/missing", "relative", "{}", 100));
        assertEquals(ExchangeAssessmentBridge.unavailable(), ExchangeAssessmentBridge.invoke("/missing", temp.toString(), "é".repeat(17000), 100));
    }
    @Test void serverSnapshotsExactEffectsWithoutDisclosingNamesOrMutatingStacks() {
        var payment = new ItemStack(Items.DIAMOND, 3);
        var reward = new ItemStack(Items.STONE, 4);
        var before = payment.copy();
        String encoded = PlayerAssessmentSnapshot.exchange(PlayerAssessmentTest.PLAYER, CONTEXT, List.of(payment), List.of(reward));
        var request = JsonParser.parseString(encoded).getAsJsonObject();
        assertEquals(3, request.get("schemaVersion").getAsInt());
        assertEquals("3", request.getAsJsonArray("offering").get(0).getAsJsonObject().get("count").getAsString());
        assertEquals("4", request.getAsJsonArray("reward").get(0).getAsJsonObject().get("count").getAsString());
        payment.set(DataComponents.CUSTOM_NAME, Component.literal("PRIVATE_CANARY /etc/passwd"));
        String renamed = PlayerAssessmentSnapshot.exchange(PlayerAssessmentTest.PLAYER, CONTEXT, List.of(payment), List.of(reward));
        assertTrue(renamed.contains("unsupported"));
        assertFalse(renamed.contains("PRIVATE_CANARY"));
        assertFalse(renamed.contains("/etc/passwd"));
        payment.remove(DataComponents.CUSTOM_NAME);
        assertTrue(ItemStack.matches(before, payment));
        for (var empty : List.of(List.<ItemStack>of(), List.of(ItemStack.EMPTY)))
            assertThrows(IllegalArgumentException.class, () ->
                    PlayerAssessmentSnapshot.exchange(PlayerAssessmentTest.PLAYER, CONTEXT, empty, List.of(reward)));
    }
    @Test void realOperatorRoundTripUsesActivePrivateCatalogue() throws Exception {
        var fixture = new OfferingFixture();
        fixture.useRealOperator(temp.resolve("workspace"));
        String cmd = temp.resolve("workspace/public-test-operator.sh").toString();
        String root = temp.resolve("workspace").toString();
        var selected = RepositoryAssessmentBridge.invoke(cmd, root,
                PlayerAssessmentSnapshot.repository(PlayerAssessmentTest.PLAYER, java.util.UUID.randomUUID(), 1,
                        List.of(new ItemStack(Items.DIAMOND))), false, 8000);
        String request = PlayerAssessmentSnapshot.exchange(PlayerAssessmentTest.PLAYER, selected.context(),
                List.of(new ItemStack(Items.DIAMOND)), List.of(new ItemStack(Items.DIAMOND)));
        assertTrue(ExchangeAssessmentBridge.invoke(cmd, root, request, 8000).approves(selected.context()));
    }
}
