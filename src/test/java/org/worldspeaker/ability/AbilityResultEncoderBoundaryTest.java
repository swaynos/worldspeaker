package org.worldspeaker.ability;

import com.google.gson.JsonParser;
import org.junit.jupiter.api.Test;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.UUID;

import static org.junit.jupiter.api.Assertions.*;
import static org.worldspeaker.ability.AbilityResultValidator.*;
import static org.worldspeaker.ability.AbilityResultEmitter.EncodingFailure.*;

class AbilityResultEncoderBoundaryTest {
    private static final long MAX_SAFE = 9_007_199_254_740_991L;

    @Test
    void sizeGuardUsesEncodedBytesAndDiscardsAllPartialOutput() throws Exception {
        var base = (ObservePlayerResult) fixture("query executed snapshot");
        int baseSize = AbilityResultEmitter.encode(base).bytes().length;
        int room = 4096 - baseSize;
        // These overlong resource IDs deliberately bypass the private constructor.
        // Exactly 4096 bytes reaches semantic validation; 4097 stops at the size guard.
        for (int extra : new int[]{room - 1, room, room + 1, 100_000}) {
            var facts = facts(base.facts(), 18, 20, base.facts().dimension() + "a".repeat(extra));
            failure(observe(base.identity(), base.queryId(), facts), extra <= room ? INVALID_VALUE : SIZE_LIMIT);
        }
        // Escaping, rather than source UTF-8 length, determines the output budget.
        int escapedChars = room / 6 + 1;
        assertTrue(escapedChars * 2 < room);
        failure(observe(base.identity(), base.queryId(), facts(base.facts(), 18, 20,
                base.facts().dimension() + "é".repeat(escapedChars))), SIZE_LIMIT);
        assertNotNull(AbilityResultEmitter.encode(base).bytes(), "a failed encoding does not poison later calls");
    }

    @Test
    void nonfiniteNegativeAndIncoherentValuesNeverBecomeExecutionOutcomes() throws Exception {
        var base = (ObservePlayerResult) fixture("query executed snapshot");
        for (float value : new float[]{Float.NaN, Float.POSITIVE_INFINITY, Float.NEGATIVE_INFINITY, -Float.MIN_VALUE, 21}) {
            failure(observe(base.identity(), base.queryId(), facts(base.facts(), value, 20,
                    base.facts().dimension())), INVALID_VALUE);
        }
        failure(observe(null, base.queryId(), base.facts()), INVALID_VALUE);
        failure(observe(base.identity(), null, base.facts()), INVALID_VALUE);
        failure(observe(base.identity(), base.queryId(), null), INVALID_VALUE);
        failure(observe(base.identity(), base.queryId(), facts(base.facts(), 18, 20, "bad\"\\\n\u0000")),
                INVALID_VALUE);
        failure(null, INVALID_VALUE);
    }

    @Test
    void exactSafeIntegersAndFloatEndpointsRoundTripWithoutClamping() throws Exception {
        var base = (ObservePlayerResult) fixture("query executed snapshot");
        for (long number : new long[]{0, MAX_SAFE, MAX_SAFE + 1, -1, Long.MAX_VALUE}) {
            var identity = identity(base.identity(), number, number, null);
            var f = base.facts();
            var value = observe(identity, base.queryId(), new ObserveFacts(f.targetPlayerId(), number,
                    -0.0f, Float.MAX_VALUE, f.dimension(), f.biome(), f.holdingItem()));
            if (number < 0 || number > MAX_SAFE) {
                failure(value, INVALID_VALUE);
            } else {
                var encoded = AbilityResultEmitter.encode(value);
                assertNull(encoded.failure());
                var decoded = (ObservePlayerResult) validateAbilityResultBytes(encoded.bytes());
                assertNotNull(decoded);
                assertEquals(number, decoded.identity().policyRevision());
                assertEquals(number, decoded.facts().observedAt());
                assertEquals(0x80000000, Float.floatToRawIntBits(decoded.facts().health()));
                assertEquals(Float.MAX_VALUE, decoded.facts().maxHealth());
            }
        }
        var rate = (ObservePlayerResult) fixture("rejected rate_limited with known hint");
        for (long retry : new long[]{-1, 0, 30_000, 30_001, MAX_SAFE}) {
            var value = observe(identity(rate.identity(), 7, null, retry), rate.queryId(), null);
            if (retry >= 0 && retry <= 30_000) assertNull(AbilityResultEmitter.encode(value).failure());
            else failure(value, INVALID_VALUE);
        }
    }

    @Test
    void lightningStepAndExactDamageBoundsAreCheckedAfterEncoding() throws Exception {
        var base = (StrikeLightningResult) fixture("damage mode applied");
        var f = base.facts();
        for (float absorption : new float[]{0, Float.MIN_VALUE, Float.NaN}) {
            var steps = List.<LightningStep>of(new PresentationStep(StepState.CONFIRMED),
                    new DamageStep(StepState.CONFIRMED, 5f, absorption, DamageDisposition.APPLIED));
            var value = lightning(base, steps);
            if (absorption == 0) assertNull(AbilityResultEmitter.encode(value).failure());
            else failure(value, INVALID_VALUE); // five plus a subnormal exceeds five exactly
        }
        failure(lightning(base, List.of(f.steps().get(0), f.steps().get(1), f.steps().get(0))), INVALID_VALUE);
        failure(lightning(base, List.of(f.steps().get(1), f.steps().get(0))), INVALID_VALUE);
        failure(lightning(base, List.of()), INVALID_VALUE);
        for (int x : new int[]{-33_554_432, 33_554_431}) {
            for (int y : new int[]{-2048, 2047}) {
                var position = new BlockPosition(x, y, x);
                var value = construct(StrikeLightningResult.class,
                        new Class<?>[]{OutcomeIdentity.class, UUID.class, LightningFacts.class},
                        base.identity(), base.actionId(), new LightningFacts(f.actionId(), f.targetPlayerId(),
                                f.dimension(), f.executedAt(), position, f.visualOnly(), f.steps()));
                var encoded = AbilityResultEmitter.encode(value);
                assertNull(encoded.failure());
                var decoded = (StrikeLightningResult) validateAbilityResultBytes(encoded.bytes());
                assertEquals(position, decoded.facts().coordinates());
            }
        }
        assertThrows(IllegalArgumentException.class, () -> new BlockPosition(33_554_432, 0, 0));
        assertThrows(IllegalArgumentException.class, () -> new BlockPosition(0, 2048, 0));
    }

    private static OutcomeIdentity identity(OutcomeIdentity i, long revision, Long observed, Long retry) {
        return new OutcomeIdentity(i.serverId(), i.worldId(), i.characterId(), i.requestId(), i.invocationId(),
                i.abilityId(), i.contractVersion(), revision, i.serverEpochId(), i.state(), i.reasonCode(),
                observed, i.executedAt(), retry);
    }

    private static ObserveFacts facts(ObserveFacts f, float health, float max, String dimension) {
        return new ObserveFacts(f.targetPlayerId(), f.observedAt(), health, max, dimension, f.biome(), f.holdingItem());
    }

    private static ObservePlayerResult observe(OutcomeIdentity identity, UUID query, ObserveFacts facts) throws Exception {
        return construct(ObservePlayerResult.class,
                new Class<?>[]{OutcomeIdentity.class, UUID.class, ObserveFacts.class}, identity, query, facts);
    }

    private static StrikeLightningResult lightning(StrikeLightningResult base, List<LightningStep> steps) throws Exception {
        var f = base.facts();
        return construct(StrikeLightningResult.class,
                new Class<?>[]{OutcomeIdentity.class, UUID.class, LightningFacts.class},
                base.identity(), base.actionId(), new LightningFacts(f.actionId(), f.targetPlayerId(),
                        f.dimension(), f.executedAt(), f.coordinates(), f.visualOnly(), steps));
    }

    // Test-only fault injection; no constructor visibility or production authority is broadened.
    private static <T> T construct(Class<T> type, Class<?>[] parameters, Object... arguments) throws Exception {
        var constructor = type.getDeclaredConstructor(parameters);
        constructor.setAccessible(true);
        return constructor.newInstance(arguments);
    }

    private static void failure(AbilityResult value, AbilityResultEmitter.EncodingFailure expected) {
        var result = AbilityResultEmitter.encode(value);
        assertEquals(expected, result.failure());
        assertNull(result.bytes(), "no partial JSON or fabricated failure outcome may escape");
    }

    private static AbilityResult fixture(String name) throws Exception {
        var corpus = JsonParser.parseString(Files.readString(
                Path.of("compatibility/ability-results-v1-corpus.json"))).getAsJsonObject();
        for (var item : corpus.getAsJsonArray("positiveCases")) {
            var entry = item.getAsJsonObject();
            if (!name.equals(entry.get("name").getAsString())) continue;
            String text = corpus.get("prefix").getAsString() + entry.get("tail").getAsString();
            for (var fact : corpus.getAsJsonObject("facts").entrySet())
                text = text.replace("{{" + fact.getKey() + "}}", fact.getValue().getAsString());
            var value = validateAbilityResultBytes(text.getBytes(StandardCharsets.UTF_8));
            assertNotNull(value);
            return value;
        }
        throw new AssertionError("missing fixture " + name);
    }
}
