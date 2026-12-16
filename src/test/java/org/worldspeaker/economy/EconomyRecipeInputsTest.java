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

    @Test
    void oversizedChestUsesOnlyUniformPlanks() {
        var slots = java.util.Collections.nCopies(8, List.of("oak", "birch", "spruce"));
        assertFalse(EconomyRecipeInputs.expand(slots, 4096).supported());
        var variants = EconomyRecipeInputs.uniform(slots, 4096).variants();
        assertEquals(3, variants.size());
        for (String wood : slots.getFirst()) assertTrue(variants.contains(java.util.Collections.nCopies(8, wood)));
    }

    @Test
    void groupedChoicesPreserveSlotsAndRespectProductBound() {
        var slots = List.of(List.of("b", "a"), List.of("a", "c"), List.of("a", "b"));
        assertEquals("ingredient_expansion_limit", EconomyRecipeInputs.uniform(slots, 3).failure());
        var variants = EconomyRecipeInputs.uniform(slots, 4).variants();
        assertEquals(4, variants.size());
        assertTrue(variants.contains(List.of("b", "a", "b")));
        assertTrue(variants.contains(List.of("a", "c", "a")));
        assertFalse(EconomyRecipeInputs.uniform(List.of(List.of()), 4).supported());
    }
}
