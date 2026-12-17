package org.worldspeaker.economy;

import java.util.List;
import java.util.Map;
import java.nio.file.Path;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import static org.junit.jupiter.api.Assertions.*;
import static org.worldspeaker.economy.ExchangeEconomy.*;

class ExchangeEconomyTest {
    @TempDir Path temp;
    static final String CONTEXT = "a".repeat(64);
    static final String DIAMOND = "minecraft:diamond", STONE = "minecraft:stone";
    static Price price(String value, boolean offering, boolean reward) {
        return new Price(Value.parse(value), offering, reward);
    }
    static Snapshot snapshot(String context) {
        return new Snapshot(context, Map.of(DIAMOND, price("1", true, true), STONE, price("1/3", true, true)));
    }
    @Test void exactValuesSupportParityAndMixedPaymentsWithoutRounding() {
        var s = snapshot(CONTEXT);
        assertEquals(Outcome.APPROVED, s.assess(List.of(new Amount(STONE, 3)), List.of(new Amount(DIAMOND, 1))));
        assertEquals(Outcome.INSUFFICIENT, s.assess(List.of(new Amount(STONE, 2)), List.of(new Amount(DIAMOND, 1))));
        assertEquals(Outcome.APPROVED, s.assess(List.of(new Amount(STONE, 2), new Amount(DIAMOND, 1)), List.of(new Amount(STONE, 5))));
        assertEquals(Outcome.UNRESOLVED, s.assess(List.of(new Amount("minecraft:unknown", 1)), List.of(new Amount(DIAMOND, 1))));
        assertEquals(Outcome.UNRESOLVED, s.assess(List.of(), List.of(new Amount(DIAMOND, 1))));
    }
    @Test void directionsAreIndependentAndCannotBeOverriddenByHighPayment() {
        var s = new Snapshot(CONTEXT, Map.of(DIAMOND, price("1", true, false), STONE, price("1/3", false, true)));
        assertEquals(Outcome.APPROVED, s.assess(List.of(new Amount(DIAMOND, 1)), List.of(new Amount(STONE, 1))));
        assertEquals(Outcome.PROHIBITED, s.assess(List.of(new Amount(DIAMOND, 999999)), List.of(new Amount(DIAMOND, 1))));
        assertEquals(Outcome.PROHIBITED, s.assess(List.of(new Amount(STONE, 999999)), List.of(new Amount(STONE, 1))));
    }
    @Test void policyProofChangesOnlyOnTheOwningThreadAndRevokesBeforeAnotherEffect() throws Exception {
        var authority = new ExchangeEconomy(100);
        var first = snapshot(CONTEXT);
        authority.adopt(first, 10, 10);
        var firstProof=authority.current(10);
        assertTrue(authority.authorizes(firstProof, 20));
        authority.adopt(snapshot(CONTEXT), 30, 30);
        assertSame(firstProof, authority.current(30));
        assertTrue(authority.authorizes(firstProof, 30));
        var next = snapshot("b".repeat(64));
        authority.adopt(next, 40, 40);
        var nextProof=authority.current(40);
        assertFalse(authority.authorizes(firstProof, 40));
        assertTrue(authority.authorizes(nextProof, 40));
        assertNull(authority.current(140));
        assertFalse(authority.authorizes(nextProof, 140));
        var rejected = new java.util.concurrent.atomic.AtomicBoolean();
        Thread thread = new Thread(() -> {
            try { authority.adopt(first, 150, 150); }
            catch (IllegalStateException expected) { rejected.set(true); }
        });
        thread.start(); thread.join();
        assertTrue(rejected.get());
        assertNull(authority.current(150));
    }
    @Test void failureFutureDatedAndConflictingManifestsRevokeAuthority() {
        var authority = new ExchangeEconomy(100);
        var first = snapshot(CONTEXT);
        authority.adopt(first, 10, 10);
        var firstProof=authority.current(10);
        authority.adopt(null, 20, 20);
        assertFalse(authority.authorizes(firstProof, 20));
        authority.adopt(first, 30, 20);
        assertNull(authority.current(20));
        authority.adopt(first, 30, 30);
        authority.adopt(new Snapshot(CONTEXT, Map.of(DIAMOND, price("2", true, true))), 40, 40);
        assertNull(authority.current(40));
        authority.adopt(first, 50, 50);
        assertNull(authority.current(50));
        authority.adopt(snapshot("b".repeat(64)), 60, 60);
        assertNotNull(authority.current(60));
    }
    @Test void strictManifestParserRejectsDuplicateAndUntrustedFields() throws Exception {
        String row = "{\"id\":\"minecraft:diamond\",\"value\":\"1/3\",\"offering\":true,\"reward\":false}";
        String json = "{\"schemaVersion\":1,\"context\":\"" + CONTEXT + "\",\"values\":[" + row + "]}";
        assertEquals(price("1/3", true, false), decode(json).values().get(DIAMOND));
        for (String malformed : List.of(
                json + "{}", json.replace("\"schemaVersion\":1", "\"schemaVersion\":\"1\""),
                json.replace("\"value\":\"1/3\"", "\"value\":\"0\""),
                json.replace("\"value\":\"1/3\"", "\"value\":\"1/0\""),
                json.replace("\"reward\":false", "\"reward\":\"false\""),
                json.replace("\"value\":\"1/3\"", "\"value\":\"1/3\",\"value\":\"2\""),
                json.replace("[" + row + "]", "[" + row + "," + row + "]"),
                json.replace("\"offering\":true", "\"offering\":true,\"command\":\"op Player\""),
                "{\"schemaVersion\":1,\"context\":\"\",\"values\":[]}")) {
            assertThrows(java.io.IOException.class, () -> decode(malformed));
        }
        assertThrows(IllegalArgumentException.class, () -> Value.parse("1".repeat(257)));
        assertThrows(IllegalArgumentException.class, () -> new Amount(DIAMOND, 0));
    }
    @Test void actualOperatorManifestCanBeReadPrivatelyWithoutMinecraftOrModelAccess() throws Exception {
        var fixture = new OfferingFixture();
        fixture.useRealOperator(temp.resolve("workspace"));
        var manifest = ExchangeEconomyPoller.read(temp.resolve("workspace/public-test-operator.sh").toString(),
                temp.resolve("workspace").toString(), 8000);
        assertNotNull(manifest);
        assertEquals(price("1", true, true), manifest.values().get(DIAMOND));
        assertEquals(Outcome.APPROVED, manifest.assess(List.of(new Amount(DIAMOND, 1)), List.of(new Amount(DIAMOND, 1))));
        assertNull(ExchangeEconomyPoller.read("relative", temp.toString(), 100));
    }
}
