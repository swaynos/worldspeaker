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
        expandAt(alternatives, 0, new ArrayList<>(), unique, null);
        return new Expansion(List.copyOf(unique.values()), null);
    }

    /** For oversized shaped recipes only. Equal option sets share one choice. Keep the
     * original slot layout for assembly and remainder checks; mixed choices are omitted. */
    static Expansion uniform(List<List<String>> alternatives, int limit) {
        List<List<String>> groups = new ArrayList<>();
        List<Integer> slots = new ArrayList<>();
        for (List<String> options : alternatives) {
            if (options == null || options.isEmpty()) return new Expansion(List.of(), "empty_ingredient");
            if (options.size() > limit) return new Expansion(List.of(), "ingredient_expansion_limit");
            List<String> sorted = options.stream().distinct().sorted().toList();
            int group = groups.indexOf(sorted);
            if (group < 0) {
                group = groups.size();
                groups.add(sorted);
            }
            slots.add(group);
        }
        long combinations = 1;
        for (List<String> group : groups) {
            if (combinations > limit / (long) group.size()) return new Expansion(List.of(), "ingredient_expansion_limit");
            combinations *= group.size();
        }
        TreeMap<String, List<String>> unique = new TreeMap<>();
        expandAt(groups, 0, new ArrayList<>(), unique, slots);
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
                                 TreeMap<String, List<String>> unique, List<Integer> slots) {
        if (index == alternatives.size()) {
            TreeMap<String, Integer> counts = new TreeMap<>();
            List<String> variant = slots == null ? List.copyOf(current) : slots.stream().map(current::get).toList();
            variant.forEach(id -> counts.merge(id, 1, Math::addExact));
            String signature = counts.entrySet().stream()
                    .map(entry -> entry.getKey() + "=" + entry.getValue())
                    .reduce((left, right) -> left + "\n" + right)
                    .orElse("");
            unique.putIfAbsent(signature, variant);
            return;
        }
        for (String id : alternatives.get(index)) {
            current.add(id);
            expandAt(alternatives, index + 1, current, unique, slots);
            current.remove(current.size() - 1);
        }
    }

    record Expansion(List<List<String>> variants, String failure) {
        boolean supported() {
            return failure == null && !variants.isEmpty();
        }
    }
}
