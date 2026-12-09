package org.worldspeaker.economy;

import net.minecraft.SharedConstants;
import net.minecraft.core.Holder;
import net.minecraft.core.component.DataComponentMap;
import net.minecraft.core.component.DataComponents;
import net.minecraft.core.registries.BuiltInRegistries;
import net.minecraft.core.registries.Registries;
import net.minecraft.resources.Identifier;
import net.minecraft.resources.ResourceKey;
import net.minecraft.server.Bootstrap;
import net.minecraft.world.item.Item;
import net.minecraft.world.item.Items;
import net.minecraft.world.item.ItemStackTemplate;
import net.minecraft.world.item.crafting.AbstractCookingRecipe;
import net.minecraft.world.item.crafting.BlastingRecipe;
import net.minecraft.world.item.crafting.CampfireCookingRecipe;
import net.minecraft.world.item.crafting.CraftingBookCategory;
import net.minecraft.world.item.crafting.CraftingRecipe;
import net.minecraft.world.item.crafting.CookingBookCategory;
import net.minecraft.world.item.crafting.Ingredient;
import net.minecraft.world.item.crafting.Recipe;
import net.minecraft.world.item.crafting.RecipeHolder;
import net.minecraft.world.item.crafting.ShapedRecipe;
import net.minecraft.world.item.crafting.ShapedRecipePattern;
import net.minecraft.world.item.crafting.ShapelessRecipe;
import net.minecraft.world.item.crafting.SmeltingRecipe;
import net.minecraft.world.item.crafting.SmokingRecipe;
import net.minecraft.world.item.crafting.StonecutterRecipe;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;

import java.util.List;
import java.util.Map;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

final class EconomySnapshotDiscoveryTest {
    @BeforeAll
    static void bootstrapMinecraftRegistries() {
        SharedConstants.tryDetectVersion();
        Bootstrap.bootStrap();
        bindTestComponents(Items.WATER_BUCKET, 1);
        bindTestComponents(Items.IRON_INGOT, 64);
        bindTestComponents(Items.BUCKET, 16);
        bindTestComponents(Items.MILK_BUCKET, 1);
        bindTestComponents(Items.WHEAT, 64);
        bindTestComponents(Items.SUGAR, 64);
        bindTestComponents(Items.EGG, 16);
        bindTestComponents(Items.CAKE, 1);
    }

    private static void bindTestComponents(Item item, int maxStackSize) {
        Holder.Reference<Item> holder = item.builtInRegistryHolder();
        DataComponentMap components = DataComponentMap.builder()
                .set(DataComponents.MAX_STACK_SIZE, maxStackSize)
                .build();
        if (!holder.areComponentsBound()) holder.bindComponents(components);
    }

    @Test
    void discoversRegisteredItemsAndExactCraftingOutputsAndReturnedInputs() {
        ShapelessRecipe recipe = new ShapelessRecipe(
                new Recipe.CommonInfo(false),
                new CraftingRecipe.CraftingBookInfo(CraftingBookCategory.MISC, ""),
                new ItemStackTemplate(Items.IRON_INGOT, 4),
                List.of(Ingredient.of(Items.WATER_BUCKET), Ingredient.of(Items.WATER_BUCKET)));
        EconomySnapshot snapshot = EconomySnapshotDiscovery.discover(
                BuiltInRegistries.ITEM, List.of(holder("test:two_water_buckets", recipe)));

        assertTrue(snapshot.items().stream().anyMatch(item -> item.id().equals("minecraft:water_bucket")));
        assertTrue(snapshot.coverage().isEmpty(), snapshot.coverage().toString());
        EconomySnapshot.Recipe exported = snapshot.recipes().stream()
                .filter(value -> value.id().equals("test:two_water_buckets"))
                .findFirst().orElseThrow();
        assertEquals(List.of(new EconomySnapshot.StackCount("minecraft:water_bucket", 2)), exported.inputs());
        assertEquals(List.of(new EconomySnapshot.StackCount("minecraft:bucket", 2),
                new EconomySnapshot.StackCount("minecraft:iron_ingot", 4)), exported.outputs());
        assertEquals(List.of(), exported.returned());
    }

    @Test
    void actualShapedCakeDiscoveryExportsThreeEmptyBucketsAsCoOutputs() {
        Ingredient milk = Ingredient.of(Items.MILK_BUCKET);
        ShapedRecipe recipe = new ShapedRecipe(
                new Recipe.CommonInfo(false),
                new CraftingRecipe.CraftingBookInfo(CraftingBookCategory.MISC, ""),
                ShapedRecipePattern.of(Map.of(
                        'M', milk,
                        'S', Ingredient.of(Items.SUGAR),
                        'E', Ingredient.of(Items.EGG),
                        'W', Ingredient.of(Items.WHEAT)), "MMM", "SES", "WWW"),
                new ItemStackTemplate(Items.CAKE, 1));
        EconomySnapshot snapshot = EconomySnapshotDiscovery.discover(
                BuiltInRegistries.ITEM, List.of(holder("test:actual_shaped_cake", recipe)));

        assertTrue(snapshot.coverage().isEmpty(), snapshot.coverage().toString());
        assertEquals(1, snapshot.recipes().size());
        EconomySnapshot.Recipe exported = snapshot.recipes().getFirst();
        assertEquals(List.of(
                new EconomySnapshot.StackCount("minecraft:egg", 1),
                new EconomySnapshot.StackCount("minecraft:milk_bucket", 3),
                new EconomySnapshot.StackCount("minecraft:sugar", 2),
                new EconomySnapshot.StackCount("minecraft:wheat", 3)), exported.inputs());
        assertEquals(List.of(
                new EconomySnapshot.StackCount("minecraft:bucket", 3),
                new EconomySnapshot.StackCount("minecraft:cake", 1)), exported.outputs());
        assertEquals(List.of(), exported.returned());
    }

    @Test
    void exportsShapedAndSupportedProcessingRecipeFamilies() {
        Ingredient input = Ingredient.of(Items.WATER_BUCKET);
        Recipe.CommonInfo common = new Recipe.CommonInfo(false);
        CraftingRecipe.CraftingBookInfo craftingInfo =
                new CraftingRecipe.CraftingBookInfo(CraftingBookCategory.MISC, "");
        AbstractCookingRecipe.CookingBookInfo cookingInfo =
                new AbstractCookingRecipe.CookingBookInfo(CookingBookCategory.FOOD, "");
        List<RecipeHolder<?>> holders = List.of(
                holder("test:shaped", new ShapedRecipe(common, craftingInfo,
                        ShapedRecipePattern.of(Map.of('w', input), "w"),
                        new ItemStackTemplate(Items.IRON_INGOT, 3))),
                holder("test:smelting", new SmeltingRecipe(common, cookingInfo, input,
                        new ItemStackTemplate(Items.IRON_INGOT, 4), 0, 200)),
                holder("test:blasting", new BlastingRecipe(common, cookingInfo, input,
                        new ItemStackTemplate(Items.IRON_INGOT, 5), 0, 100)),
                holder("test:smoking", new SmokingRecipe(common, cookingInfo, input,
                        new ItemStackTemplate(Items.IRON_INGOT, 6), 0, 100)),
                holder("test:campfire", new CampfireCookingRecipe(common, cookingInfo, input,
                        new ItemStackTemplate(Items.IRON_INGOT, 7), 0, 600)),
                holder("test:stonecutting", new StonecutterRecipe(common, input,
                        new ItemStackTemplate(Items.IRON_INGOT, 8))));

        EconomySnapshot snapshot = EconomySnapshotDiscovery.discover(BuiltInRegistries.ITEM, holders);

        assertEquals(4, snapshot.coverage().size());
        assertEquals(List.of("test:blasting", "test:campfire", "test:smelting", "test:smoking"),
                snapshot.coverage().stream().map(EconomySnapshot.Coverage::id).toList());
        assertTrue(snapshot.coverage().stream().allMatch(entry ->
                entry.reason().equals("material_conversion_only_fuel_and_cooking_time_omitted")));
        assertFalse(snapshot.coverage().stream().anyMatch(entry -> entry.id().equals("test:stonecutting")));
        assertEquals(6, snapshot.recipes().size());
        assertEquals(List.of("test:blasting", "test:campfire", "test:shaped", "test:smelting",
                "test:smoking", "test:stonecutting"),
                snapshot.recipes().stream().map(EconomySnapshot.Recipe::id).toList());
        assertEquals(List.of(5, 7, 3, 4, 6, 8),
                snapshot.recipes().stream().map(recipe -> recipe.outputs().stream()
                        .filter(stack -> stack.id().equals("minecraft:iron_ingot"))
                        .findFirst().orElseThrow().count()).toList());
    }

    private static RecipeHolder<?> holder(String id, Recipe<?> recipe) {
        ResourceKey<Recipe<?>> key = ResourceKey.create(Registries.RECIPE, Identifier.parse(id));
        return new RecipeHolder<>(key, recipe);
    }
}
