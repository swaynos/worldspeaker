package org.worldspeaker.economy;

import net.minecraft.core.Holder;
import net.minecraft.core.Registry;
import net.minecraft.core.registries.BuiltInRegistries;
import net.minecraft.core.registries.Registries;
import net.minecraft.resources.Identifier;
import net.minecraft.server.MinecraftServer;
import net.minecraft.world.item.Item;
import net.minecraft.world.item.ItemStack;
import net.minecraft.world.item.crafting.CraftingInput;
import net.minecraft.world.item.crafting.CraftingRecipe;
import net.minecraft.world.item.crafting.Ingredient;
import net.minecraft.world.item.crafting.Recipe;
import net.minecraft.world.item.crafting.RecipeHolder;
import net.minecraft.world.item.crafting.ShapedRecipe;
import net.minecraft.world.item.crafting.ShapelessRecipe;
import net.minecraft.world.item.crafting.SingleItemRecipe;
import net.minecraft.world.item.crafting.SingleRecipeInput;
import net.minecraft.world.item.crafting.StonecutterRecipe;
import net.minecraft.world.item.crafting.CampfireCookingRecipe;
import net.minecraft.world.item.crafting.BlastingRecipe;
import net.minecraft.world.item.crafting.SmeltingRecipe;
import net.minecraft.world.item.crafting.SmokingRecipe;

import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.ArrayList;
import java.util.Collection;
import java.util.Comparator;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.TreeMap;
import java.util.TreeSet;

/** Reads the loaded server registries and recipe manager without modifying game state. */
final class EconomySnapshotDiscovery {
    static final int MAX_VARIANTS_PER_RECIPE = 4096;
    static final int MAX_TOTAL_RECIPE_VARIANTS = 50_000;

    private EconomySnapshotDiscovery() {}

    static EconomySnapshot discover(MinecraftServer server) {
        return discover(server.registryAccess().lookupOrThrow(Registries.ITEM),
                server.getRecipeManager().getRecipes());
    }

    static EconomySnapshot discover(Registry<Item> itemRegistry, Collection<RecipeHolder<?>> recipeHolders) {
        TreeMap<String, Item> itemsById = new TreeMap<>();
        itemRegistry.keySet().stream().sorted(Comparator.comparing(Identifier::toString)).forEach(id ->
                itemsById.put(id.toString(), itemRegistry.getValue(id)));

        TreeMap<String, TreeSet<String>> tagsByItem = new TreeMap<>();
        itemsById.keySet().forEach(id -> tagsByItem.put(id, new TreeSet<>()));
        TreeSet<String> tagGaps = new TreeSet<>();
        itemRegistry.getTags().forEach(tag -> {
            String tagId = tag.key().location().toString();
            tag.stream().forEach(holder -> holder.unwrapKey().ifPresentOrElse(
                    key -> {
                        String itemId = key.identifier().toString();
                        TreeSet<String> tags = tagsByItem.get(itemId);
                        if (tags == null) tagGaps.add(tagId);
                        else tags.add(tagId);
                    },
                    () -> tagGaps.add(tagId)));
        });

        List<EconomySnapshot.Item> items = itemsById.keySet().stream()
                .map(id -> new EconomySnapshot.Item(id,
                        tagsByItem.getOrDefault(id, new TreeSet<>()).stream().toList(),
                        itemNamespace(id).equals("minecraft") ? null : "unknown"))
                .toList();
        List<EconomySnapshot.Coverage> coverage = new ArrayList<>();
        itemsById.keySet().stream()
                .filter(id -> !itemNamespace(id).equals("minecraft"))
                .forEach(id -> coverage.add(new EconomySnapshot.Coverage(
                        "@item/" + id, "item_acquisition", "acquisition_unknown")));
        if (!tagGaps.isEmpty()) {
            tagGaps.forEach(tagId -> coverage.add(new EconomySnapshot.Coverage(
                    "@item-tag/" + tagId, "item_tag", "unregistered_tag_member")));
        }

        List<RecipeHolder<?>> holders = recipeHolders.stream()
                .sorted(Comparator.comparing(holder -> holder.id().identifier().toString()))
                .toList();
        Set<String> reservedRecipeIds = new HashSet<>();
        holders.forEach(holder -> reservedRecipeIds.add(holder.id().identifier().toString()));

        List<EconomySnapshot.Recipe> recipes = new ArrayList<>();
        boolean recipeVariantLimitReached = false;
        for (RecipeHolder<?> holder : holders) {
            String recipeId = holder.id().identifier().toString();
            Recipe<?> recipe = holder.value();
            String typeId = recipeTypeId(recipe);
            try {
                if (recipe.isSpecial()) {
                    coverage.add(new EconomySnapshot.Coverage(recipeId, typeId, "special_recipe"));
                    continue;
                }

                if (recipeVariantLimitReached || recipes.size() >= MAX_TOTAL_RECIPE_VARIANTS) {
                    if (isVanillaExportableRecipe(recipe)) {
                        coverage.add(new EconomySnapshot.Coverage(recipeId, typeId, "snapshot_recipe_variant_limit"));
                    } else {
                        coverage.add(new EconomySnapshot.Coverage(recipeId, typeId, "unsupported_recipe_implementation"));
                    }
                    continue;
                }

                List<EconomySnapshot.Recipe> discovered;
                if (recipe.getClass() == ShapedRecipe.class) {
                    discovered = discoverShaped(recipeId, typeId, (ShapedRecipe) recipe, itemRegistry,
                            itemsById, reservedRecipeIds, coverage);
                } else if (recipe.getClass() == ShapelessRecipe.class) {
                    discovered = discoverShapeless(recipeId, typeId, (ShapelessRecipe) recipe, itemRegistry,
                            itemsById, reservedRecipeIds);
                } else if (isVanillaProcessingRecipe(recipe)) {
                    discovered = discoverSingleItem(recipeId, typeId, (SingleItemRecipe) recipe, itemRegistry,
                            itemsById, reservedRecipeIds);
                } else {
                    coverage.add(new EconomySnapshot.Coverage(recipeId, typeId, "unsupported_recipe_implementation"));
                    continue;
                }
                if (discovered.size() > MAX_TOTAL_RECIPE_VARIANTS - recipes.size()) {
                    coverage.add(new EconomySnapshot.Coverage(recipeId, typeId, "snapshot_recipe_variant_limit"));
                    recipeVariantLimitReached = true;
                } else {
                    recipes.addAll(discovered);
                    if (isFurnaceCookingRecipe(recipe)) {
                        coverage.add(new EconomySnapshot.Coverage(recipeId, typeId,
                                "material_conversion_only_fuel_and_cooking_time_omitted"));
                    }
                }
            } catch (UnsupportedRecipe unsupported) {
                coverage.add(new EconomySnapshot.Coverage(recipeId, typeId, unsupported.reason));
            } catch (RuntimeException failure) {
                // Do not emit exception text: recipe payloads and third-party details are not log material.
                coverage.add(new EconomySnapshot.Coverage(recipeId, typeId, "recipe_discovery_failed"));
            }
        }
        return new EconomySnapshot(items, recipes, coverage);
    }

    private static String itemNamespace(String id) {
        int separator = id.indexOf(':');
        return separator < 0 ? "" : id.substring(0, separator);
    }

    private static List<EconomySnapshot.Recipe> discoverShaped(
            String id, String type, ShapedRecipe recipe, Registry<Item> itemRegistry, Map<String, Item> itemsById,
            Set<String> reservedIds, List<EconomySnapshot.Coverage> coverage) {
        if (recipe.getWidth() < 1 || recipe.getHeight() < 1 ||
                recipe.getWidth() > 3 || recipe.getHeight() > 3) {
            throw new UnsupportedRecipe("crafting_grid_out_of_bounds");
        }
        List<Optional<Ingredient>> slots = recipe.getIngredients();
        if (slots.size() != recipe.getWidth() * recipe.getHeight()) {
            throw new UnsupportedRecipe("crafting_ingredient_layout_invalid");
        }
        List<Integer> positions = new ArrayList<>();
        List<List<String>> alternatives = new ArrayList<>();
        for (int index = 0; index < slots.size(); index++) {
            Optional<Ingredient> ingredient = slots.get(index);
            if (ingredient.isEmpty()) continue;
            positions.add(index);
            alternatives.add(ingredientOptions(ingredient.get(), itemRegistry));
        }
        return discoverCraftingVariants(id, type, recipe, recipe.getWidth(), recipe.getHeight(),
                positions, alternatives, itemRegistry, itemsById, reservedIds, coverage);
    }

    private static List<EconomySnapshot.Recipe> discoverShapeless(
            String id, String type, ShapelessRecipe recipe, Registry<Item> itemRegistry,
            Map<String, Item> itemsById, Set<String> reservedIds) {
        List<Ingredient> ingredients = recipe.placementInfo().ingredients();
        if (ingredients.size() > 9) throw new UnsupportedRecipe("crafting_grid_out_of_bounds");
        List<Integer> positions = new ArrayList<>();
        List<List<String>> alternatives = new ArrayList<>();
        for (int index = 0; index < ingredients.size(); index++) {
            positions.add(index);
            alternatives.add(ingredientOptions(ingredients.get(index), itemRegistry));
        }
        return discoverCraftingVariants(id, type, recipe, 3, 3, positions, alternatives,
                itemRegistry, itemsById, reservedIds, null);
    }

    private static List<EconomySnapshot.Recipe> discoverCraftingVariants(
            String id, String type, CraftingRecipe recipe, int width, int height, List<Integer> positions,
            List<List<String>> alternatives, Registry<Item> itemRegistry, Map<String, Item> itemsById,
            Set<String> reservedIds, List<EconomySnapshot.Coverage> shapedCoverage) {
        EconomyRecipeInputs.Expansion expansion =
                EconomyRecipeInputs.expand(alternatives, MAX_VARIANTS_PER_RECIPE);
        boolean partial = shapedCoverage != null && "ingredient_expansion_limit".equals(expansion.failure());
        if (partial) expansion = EconomyRecipeInputs.uniform(alternatives, MAX_VARIANTS_PER_RECIPE);
        if (!expansion.supported()) throw new UnsupportedRecipe(expansion.failure());
        if (positions.isEmpty()) throw new UnsupportedRecipe("recipe_has_no_inputs");

        List<EconomySnapshot.Recipe> discovered = new ArrayList<>(expansion.variants().size());
        for (List<String> variant : expansion.variants()) {
            List<ItemStack> grid = emptyGrid(width * height);
            for (int inputIndex = 0; inputIndex < variant.size(); inputIndex++) {
                Item item = itemsById.get(variant.get(inputIndex));
                if (item == null) throw new UnsupportedRecipe("ingredient_item_not_registered");
                grid.set(positions.get(inputIndex), new ItemStack(item));
            }
            CraftingInput input = CraftingInput.of(width, height, grid);
            ItemStack output = recipe.assemble(input);
            List<ItemStack> returned = recipe.getRemainingItems(input);
            List<EconomySnapshot.StackCount> outputs = stackCounts(List.of(output), itemRegistry);
            if (outputs.isEmpty()) throw new UnsupportedRecipe("empty_recipe_output");
            // CraftingInput.of trims empty border rows/columns. Remainder slots
            // correspond to that actual input, not the original padded grid.
            List<ItemStack> consumedSlots = input.items();
            if (returned.size() != consumedSlots.size()) throw new UnsupportedRecipe("remainder_slot_count_mismatch");
            List<EconomyRecipeRemainders.Slot> slots = new ArrayList<>(consumedSlots.size());
            for (int slot = 0; slot < consumedSlots.size(); slot++) {
                List<EconomySnapshot.StackCount> consumed = stackCounts(List.of(consumedSlots.get(slot)), itemRegistry);
                List<EconomySnapshot.StackCount> remainder = stackCounts(List.of(returned.get(slot)), itemRegistry);
                slots.add(new EconomyRecipeRemainders.Slot(
                        consumed.isEmpty() ? null : consumed.getFirst(),
                        remainder.isEmpty() ? null : remainder.getFirst()));
            }
            EconomyRecipeRemainders.Split split = EconomyRecipeRemainders.split(outputs, slots);
            String outputId = variantId(id, variant, expansion.variants().size(), reservedIds);
            discovered.add(new EconomySnapshot.Recipe(
                    outputId, EconomyRecipeInputs.counts(variant), split.outputs(), split.returned()));
        }
        if (partial) shapedCoverage.add(new EconomySnapshot.Coverage(id, type, "uniform_ingredients_only"));
        return discovered;
    }

    private static List<EconomySnapshot.Recipe> discoverSingleItem(
            String id, String type, SingleItemRecipe recipe, Registry<Item> itemRegistry,
            Map<String, Item> itemsById, Set<String> reservedIds) {
        List<String> options = ingredientOptions(recipe.input(), itemRegistry);
        EconomyRecipeInputs.Expansion expansion =
                EconomyRecipeInputs.expand(List.of(options), MAX_VARIANTS_PER_RECIPE);
        if (!expansion.supported()) throw new UnsupportedRecipe(expansion.failure());

        List<EconomySnapshot.Recipe> discovered = new ArrayList<>(expansion.variants().size());
        for (List<String> variant : expansion.variants()) {
            Item item = itemsById.get(variant.getFirst());
            if (item == null) throw new UnsupportedRecipe("ingredient_item_not_registered");
            ItemStack output = recipe.assemble(new SingleRecipeInput(new ItemStack(item)));
            List<EconomySnapshot.StackCount> outputs = stackCounts(List.of(output), itemRegistry);
            if (outputs.isEmpty()) throw new UnsupportedRecipe("empty_recipe_output");
            String outputId = variantId(id, variant, expansion.variants().size(), reservedIds);
            discovered.add(new EconomySnapshot.Recipe(outputId, EconomyRecipeInputs.counts(variant), outputs, List.of()));
        }
        return discovered;
    }

    private static boolean isVanillaProcessingRecipe(Recipe<?> recipe) {
        return recipe.getClass() == SmeltingRecipe.class
                || recipe.getClass() == BlastingRecipe.class
                || recipe.getClass() == SmokingRecipe.class
                || recipe.getClass() == CampfireCookingRecipe.class
                || recipe.getClass() == StonecutterRecipe.class;
    }

    private static boolean isFurnaceCookingRecipe(Recipe<?> recipe) {
        return recipe.getClass() == SmeltingRecipe.class
                || recipe.getClass() == BlastingRecipe.class
                || recipe.getClass() == SmokingRecipe.class
                || recipe.getClass() == CampfireCookingRecipe.class;
    }

    private static boolean isVanillaExportableRecipe(Recipe<?> recipe) {
        return recipe.getClass() == ShapedRecipe.class
                || recipe.getClass() == ShapelessRecipe.class
                || isVanillaProcessingRecipe(recipe);
    }

    private static List<String> ingredientOptions(Ingredient ingredient, Registry<Item> itemRegistry) {
        TreeSet<String> options = new TreeSet<>();
        for (Holder<Item> holder : ingredient.items().toList()) {
            Optional<net.minecraft.resources.ResourceKey<Item>> key = holder.unwrapKey();
            if (key.isEmpty()) throw new UnsupportedRecipe("ingredient_item_unregistered");
            Identifier id = key.get().identifier();
            if (!itemRegistry.containsKey(id)) throw new UnsupportedRecipe("ingredient_item_unregistered");
            options.add(id.toString());
        }
        return List.copyOf(options);
    }

    private static List<EconomySnapshot.StackCount> stackCounts(
            List<ItemStack> stacks, Registry<Item> itemRegistry) {
        TreeMap<String, Integer> counts = new TreeMap<>();
        for (ItemStack stack : stacks) {
            if (stack == null || stack.isEmpty()) continue;
            if (!stack.getComponentsPatch().isEmpty()) {
                throw new UnsupportedRecipe("nonempty_stack_components");
            }
            Identifier id = itemRegistry.getKey(stack.getItem());
            if (id == null) throw new UnsupportedRecipe("output_item_not_registered");
            counts.merge(id.toString(), stack.getCount(), Math::addExact);
        }
        return counts.entrySet().stream()
                .map(entry -> new EconomySnapshot.StackCount(entry.getKey(), entry.getValue()))
                .toList();
    }

    private static String recipeTypeId(Recipe<?> recipe) {
        try {
            Identifier id = BuiltInRegistries.RECIPE_TYPE.getKey(recipe.getType());
            return id == null ? "unregistered" : id.toString();
        } catch (RuntimeException ignored) {
            return "unavailable";
        }
    }

    private static List<ItemStack> emptyGrid(int size) {
        List<ItemStack> grid = new ArrayList<>(size);
        for (int index = 0; index < size; index++) grid.add(ItemStack.EMPTY);
        return grid;
    }

    private static String variantId(String sourceId, List<String> variant, int variantCount,
                                    Set<String> reservedIds) {
        if (variantCount == 1) return sourceId;
        String fingerprint = digest(inputSignature(variant));
        String candidate = sourceId + "/worldspeaker_variant_" + fingerprint;
        int collisionIndex = 0;
        while (reservedIds.contains(candidate)) {
            candidate = sourceId + "/worldspeaker_variant_" + fingerprint + "_" + ++collisionIndex;
        }
        reservedIds.add(candidate);
        return candidate;
    }

    private static String inputSignature(List<String> variant) {
        return EconomyRecipeInputs.counts(variant).stream()
                .map(stack -> stack.id() + "=" + stack.count())
                .reduce((left, right) -> left + "\n" + right)
                .orElse("");
    }

    private static String digest(String input) {
        try {
            byte[] hash = MessageDigest.getInstance("SHA-256").digest(input.getBytes(java.nio.charset.StandardCharsets.UTF_8));
            StringBuilder result = new StringBuilder(hash.length * 2);
            char[] hexadecimal = "0123456789abcdef".toCharArray();
            for (byte value : hash) {
                result.append(hexadecimal[(value >>> 4) & 0x0f]);
                result.append(hexadecimal[value & 0x0f]);
            }
            return result.toString();
        } catch (NoSuchAlgorithmException impossible) {
            throw new IllegalStateException("SHA-256 is unavailable", impossible);
        }
    }

    private static final class UnsupportedRecipe extends RuntimeException {
        private final String reason;

        private UnsupportedRecipe(String reason) {
            super(reason);
            this.reason = reason;
        }
    }
}
