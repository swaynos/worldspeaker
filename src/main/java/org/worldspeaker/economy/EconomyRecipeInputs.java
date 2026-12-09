package org.worldspeaker.economy;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;

/** Bounded deterministic expansion of vanilla ingredient alternatives to concrete item inputs. */
final class EconomyRecipeInputs {
    private EconomyRecipeInputs() {}

    static Expansion expand(List<List<String>> alternatives, int limit) {
        if (alternatives == null || alternatives.isEmpty() || limit < 1) {
            return new Expansion(List.of(), "empty_ingredient");
        }

        long combinations = 1;
        for (List<String> options : alternatives) {
            if (options == null || options.isEmpty()) return new Expansion(List.of(), "empty_ingredient");
            if (combinations > limit / (long) options.size()) {
                return new Expansion(List.of(), "ingredient_expansion_limit");
            }
            combinations *= options.size();
        }

        TreeMap<String, List<String>> unique = new TreeMap<>();
        expandAt(alternatives, 0, new ArrayList<>(), unique);
        return new Expansion(List.copyOf(unique.values()), null);
    }

    static List<EconomySnapshot.StackCount> counts(List<String> variant) {
        Map<String, Integer> counts = new TreeMap<>();
        for (String id : variant) counts.merge(id, 1, Math::addExact);
        return counts.entrySet().stream()
                .map(entry -> new EconomySnapshot.StackCount(entry.getKey(), entry.getValue()))
                .toList();
    }

    private static void expandAt(List<List<String>> alternatives, int index, List<String> current,
                                 TreeMap<String, List<String>> unique) {
        if (index == alternatives.size()) {
            TreeMap<String, Integer> counts = new TreeMap<>();
            current.forEach(id -> counts.merge(id, 1, Math::addExact));
            String signature = counts.entrySet().stream()
                    .map(entry -> entry.getKey() + "=" + entry.getValue())
                    .reduce((left, right) -> left + "\n" + right)
                    .orElse("");
            unique.putIfAbsent(signature, List.copyOf(current));
            return;
        }
        for (String id : alternatives.get(index)) {
            current.add(id);
            expandAt(alternatives, index + 1, current, unique);
            current.remove(current.size() - 1);
        }
    }

    record Expansion(List<List<String>> variants, String failure) {
        boolean supported() {
            return failure == null && !variants.isEmpty();
        }
    }
}
