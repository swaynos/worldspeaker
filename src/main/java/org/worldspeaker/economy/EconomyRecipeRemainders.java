package org.worldspeaker.economy;

import java.util.ArrayList;
import java.util.List;

/** Distinguishes unchanged catalysts from newly produced crafting containers. */
final class EconomyRecipeRemainders {
    private EconomyRecipeRemainders() {}

    record Slot(EconomySnapshot.StackCount consumed, EconomySnapshot.StackCount remainder) {}

    record Split(List<EconomySnapshot.StackCount> outputs, List<EconomySnapshot.StackCount> returned) {
        Split {
            outputs = List.copyOf(outputs);
            returned = List.copyOf(returned);
        }
    }

    static Split split(List<EconomySnapshot.StackCount> primaryOutputs, List<Slot> slots) {
        List<EconomySnapshot.StackCount> outputs = new ArrayList<>(primaryOutputs);
        List<EconomySnapshot.StackCount> returned = new ArrayList<>();
        for (Slot slot : slots) {
            EconomySnapshot.StackCount remainder = slot.remainder();
            if (remainder == null) continue;
            EconomySnapshot.StackCount consumed = slot.consumed();
            int unchanged = consumed != null && consumed.id().equals(remainder.id())
                    ? Math.min(consumed.count(), remainder.count()) : 0;
            if (unchanged > 0) {
                returned.add(new EconomySnapshot.StackCount(remainder.id(), unchanged));
            }
            int produced = remainder.count() - unchanged;
            if (produced > 0) {
                outputs.add(new EconomySnapshot.StackCount(remainder.id(), produced));
            }
        }
        return new Split(outputs, returned);
    }
}
