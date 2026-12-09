package org.worldspeaker.economy;

import org.junit.jupiter.api.Test;

import java.util.List;

import static org.junit.jupiter.api.Assertions.assertEquals;

final class EconomyRecipeRemaindersTest {
    private static EconomySnapshot.StackCount stack(String id, int count) {
        return new EconomySnapshot.StackCount("minecraft:" + id, count);
    }

    @Test
    void cakeReturnsEmptyBucketsAsOutputsNotFreeMilkCatalysts() {
        var split = EconomyRecipeRemainders.split(List.of(stack("cake", 1)), List.of(
                new EconomyRecipeRemainders.Slot(stack("milk_bucket", 1), stack("bucket", 1)),
                new EconomyRecipeRemainders.Slot(stack("milk_bucket", 1), stack("bucket", 1)),
                new EconomyRecipeRemainders.Slot(stack("milk_bucket", 1), stack("bucket", 1)),
                new EconomyRecipeRemainders.Slot(stack("wheat", 1), null)));
        var recipe = new EconomySnapshot.Recipe("minecraft:cake",
                List.of(stack("milk_bucket", 3), stack("wheat", 1)), split.outputs(), split.returned());
        assertEquals(List.of(stack("bucket", 3), stack("cake", 1)), recipe.outputs());
        assertEquals(List.of(), recipe.returned());
    }

    @Test
    void unchangedCatalystsAreBoundedByTheConsumedSlot() {
        var split = EconomyRecipeRemainders.split(List.of(stack("stone", 1)), List.of(
                new EconomyRecipeRemainders.Slot(stack("bucket", 1), stack("bucket", 2))));
        assertEquals(List.of(stack("bucket", 1)), split.returned());
        assertEquals(List.of(stack("stone", 1), stack("bucket", 1)), split.outputs());
    }

    @Test
    void anotherSlotCannotTurnAProducedBucketIntoAReturnedCatalyst() {
        var split = EconomyRecipeRemainders.split(List.of(stack("cake", 1)), List.of(
                new EconomyRecipeRemainders.Slot(stack("milk_bucket", 1), stack("bucket", 1)),
                new EconomyRecipeRemainders.Slot(stack("bucket", 1), null)));
        assertEquals(List.of(), split.returned());
        assertEquals(List.of(stack("cake", 1), stack("bucket", 1)), split.outputs());
    }

    @Test
    void anEmptySlotRemainderIsAnOutputNotACatalyst() {
        var split = EconomyRecipeRemainders.split(List.of(stack("cake", 1)), List.of(
                new EconomyRecipeRemainders.Slot(null, stack("bucket", 1))));
        assertEquals(List.of(), split.returned());
        assertEquals(List.of(stack("cake", 1), stack("bucket", 1)), split.outputs());
    }

    @Test
    void absentRemaindersDoNotChangeOrdinaryRecipes() {
        var split = EconomyRecipeRemainders.split(List.of(stack("stone", 1)), List.of(
                new EconomyRecipeRemainders.Slot(stack("cobblestone", 1), null),
                new EconomyRecipeRemainders.Slot(null, null)));
        assertEquals(List.of(stack("stone", 1)), split.outputs());
        assertEquals(List.of(), split.returned());
    }
}
