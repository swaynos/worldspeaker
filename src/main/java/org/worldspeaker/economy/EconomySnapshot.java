package org.worldspeaker.economy;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;

import java.util.ArrayList;
import java.util.Collection;
import java.util.Comparator;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.TreeMap;
import java.util.TreeSet;

/** Immutable, deterministic representation of the server-side economy snapshot. */
public record EconomySnapshot(List<Item> items, List<Recipe> recipes, List<Coverage> coverage) {
    public EconomySnapshot {
        items = items.stream()
                .map(item -> new Item(item.id(), item.tags(), item.acquisition()))
                .sorted(Comparator.comparing(Item::id))
                .toList();
        requireUnique(items.stream().map(Item::id).toList(), "item");

        recipes = recipes.stream()
                .map(recipe -> new Recipe(recipe.id(), recipe.inputs(), recipe.outputs(), recipe.returned()))
                .sorted(Comparator.comparing(Recipe::id))
                .toList();
        requireUnique(recipes.stream().map(Recipe::id).toList(), "recipe");

        coverage = coverage.stream()
                .map(entry -> new Coverage(entry.id(), entry.type(), entry.reason()))
                .sorted(Comparator.comparing(Coverage::id)
                        .thenComparing(Coverage::type)
                        .thenComparing(Coverage::reason))
                .toList();
    }

    public JsonObject toJson() {
        JsonObject root = new JsonObject();
        root.addProperty("schemaVersion", 1);

        JsonArray itemArray = new JsonArray();
        for (Item item : items) {
            JsonObject encoded = new JsonObject();
            encoded.addProperty("id", item.id());
            JsonArray tags = new JsonArray();
            item.tags().forEach(tags::add);
            encoded.add("tags", tags);
            if (item.acquisition() != null) encoded.addProperty("acquisition", item.acquisition());
            itemArray.add(encoded);
        }
        root.add("items", itemArray);

        JsonArray recipeArray = new JsonArray();
        for (Recipe recipe : recipes) {
            JsonObject encoded = new JsonObject();
            encoded.addProperty("id", recipe.id());
            encoded.add("inputs", stackArray(recipe.inputs()));
            encoded.add("outputs", stackArray(recipe.outputs()));
            encoded.add("returned", stackArray(recipe.returned()));
            recipeArray.add(encoded);
        }
        root.add("recipes", recipeArray);

        JsonArray coverageArray = new JsonArray();
        for (Coverage entry : coverage) {
            JsonObject encoded = new JsonObject();
            encoded.addProperty("id", entry.id());
            encoded.addProperty("type", entry.type());
            encoded.addProperty("reason", entry.reason());
            coverageArray.add(encoded);
        }
        root.add("coverage", coverageArray);
        return root;
    }

    private static JsonArray stackArray(List<StackCount> stacks) {
        JsonArray array = new JsonArray();
        for (StackCount stack : stacks) {
            JsonObject encoded = new JsonObject();
            encoded.addProperty("id", stack.id());
            // The snapshot contract treats counts as exact rational strings.
            encoded.addProperty("count", Integer.toString(stack.count()));
            array.add(encoded);
        }
        return array;
    }

    private static void requireUnique(List<String> values, String kind) {
        if (new TreeSet<>(values).size() != values.size()) {
            throw new IllegalArgumentException("duplicate " + kind + " id");
        }
    }

    private static String requireText(String value, String field) {
        Objects.requireNonNull(value, field);
        if (value.isBlank()) throw new IllegalArgumentException(field + " must not be blank");
        return value;
    }

    private static List<String> sortedDistinct(Collection<String> values) {
        return List.copyOf(new TreeSet<>(values));
    }

    private static List<StackCount> normalizeStacks(Collection<StackCount> stacks) {
        Map<String, Integer> totals = new TreeMap<>();
        for (StackCount stack : stacks) {
            totals.merge(stack.id(), stack.count(), Math::addExact);
        }
        List<StackCount> normalized = new ArrayList<>(totals.size());
        totals.forEach((id, count) -> normalized.add(new StackCount(id, count)));
        return List.copyOf(normalized);
    }

    public record Item(String id, List<String> tags, String acquisition) {
        public Item(String id, List<String> tags) {
            this(id, tags, null);
        }

        public Item {
            id = requireText(id, "item id");
            tags = sortedDistinct(tags);
            tags.forEach(tag -> requireText(tag, "tag id"));
            if (acquisition != null) acquisition = requireText(acquisition, "item acquisition");
        }
    }

    public record StackCount(String id, int count) {
        public StackCount {
            id = requireText(id, "stack id");
            if (count <= 0) throw new IllegalArgumentException("stack count must be positive");
        }
    }

    public record Recipe(String id, List<StackCount> inputs, List<StackCount> outputs,
                         List<StackCount> returned) {
        public Recipe {
            id = requireText(id, "recipe id");
            inputs = normalizeStacks(inputs);
            outputs = normalizeStacks(outputs);
            returned = normalizeStacks(returned);
            if (inputs.isEmpty() || outputs.isEmpty()) {
                throw new IllegalArgumentException("supported recipes require inputs and outputs");
            }
        }
    }

    /** One unsupported recipe or discovery gap; deliberately contains no source payload. */
    public record Coverage(String id, String type, String reason) {
        public Coverage {
            id = requireText(id, "coverage id");
            type = requireText(type, "coverage type");
            reason = requireText(reason, "coverage reason");
        }
    }
}
