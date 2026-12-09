package org.worldspeaker.economy;

import org.junit.jupiter.api.Test;

import java.util.List;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

final class EconomyRecipeInputsTest {
    @Test
    void alternativesExpandToSortedConcreteInputsAndCoalesceEquivalentMultisets() {
        EconomyRecipeInputs.Expansion expansion = EconomyRecipeInputs.expand(List.of(
                List.of("minecraft:birch_log", "minecraft:oak_log"),
                List.of("minecraft:birch_log", "minecraft:oak_log")), 8);

        assertTrue(expansion.supported());
        assertEquals(List.of(
                List.of("minecraft:birch_log", "minecraft:oak_log"),
                List.of("minecraft:birch_log", "minecraft:birch_log"),
                List.of("minecraft:oak_log", "minecraft:oak_log")), expansion.variants());
        assertEquals(List.of(
                new EconomySnapshot.StackCount("minecraft:birch_log", 1),
                new EconomySnapshot.StackCount("minecraft:oak_log", 2)),
                EconomyRecipeInputs.counts(List.of("minecraft:oak_log", "minecraft:birch_log",
                        "minecraft:oak_log")));
    }

    @Test
    void emptyIngredientsAndExpansionOverBoundAreReportedAsGaps() {
        assertEquals("empty_ingredient",
                EconomyRecipeInputs.expand(List.of(List.of()), 8).failure());
        assertEquals("ingredient_expansion_limit",
                EconomyRecipeInputs.expand(List.of(List.of("a", "b"), List.of("c", "d")), 3).failure());
        assertFalse(EconomyRecipeInputs.expand(List.of(List.of("a")), 1).variants().isEmpty());
    }
}
