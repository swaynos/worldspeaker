package org.worldspeaker.economy;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import net.minecraft.core.component.DataComponents;
import net.minecraft.core.registries.BuiltInRegistries;
import net.minecraft.world.item.ItemStack;
import net.minecraft.world.item.Items;
import java.util.UUID;

/** Server-thread-only extraction. The worker receives only this bounded serialized value. */
public final class PlayerAssessmentSnapshot {
    private PlayerAssessmentSnapshot() {}

    public static String capture(UUID player, String side, ItemStack held) {
        if (player == null || !side.equals("reward") || held.isEmpty())
            throw new IllegalArgumentException("unsupported assessment");
        JsonObject request = new JsonObject();
        request.addProperty("schemaVersion", 1);
        request.addProperty("playerId", player.toString());
        request.addProperty("side", side);
        request.add("stack", stack(held, 0, new int[]{0}));
        String json = request.toString();
        if (json.length() > 32768) throw new IllegalArgumentException("assessment limit");
        return json;
    }

    /** Only the world resolver supplies these copied slots; this API never accepts a Player or inventory. */
    public static String repository(UUID player, UUID selection, long revision, java.util.List<ItemStack> slots) {
        if (player == null || selection == null || revision < 1 || slots == null || slots.size() > 54)
            throw new IllegalArgumentException("unsupported repository");
        JsonObject request = new JsonObject();
        request.addProperty("schemaVersion", 2);
        request.addProperty("playerId", player.toString());
        request.addProperty("side", "offering");
        request.addProperty("selectionId", selection.toString());
        request.addProperty("revision", Long.toString(revision));
        JsonArray stacks = new JsonArray();
        int[] nodes = {0};
        for (ItemStack slot : slots) if (!slot.isEmpty()) stacks.add(stack(slot, 0, nodes));
        request.add("stacks", stacks);
        String json = request.toString();
        if (json.getBytes(java.nio.charset.StandardCharsets.UTF_8).length > 32768)
            throw new IllegalArgumentException("assessment limit");
        return json;
    }

    /** Exact server-selected effects only; no caller-selected catalogue, policy or price. */
    public static String exchange(UUID player, String context, java.util.List<ItemStack> offering,
                                  java.util.List<ItemStack> reward) {
        if (player == null || context == null || !context.matches("[a-f0-9]{64}"))
            throw new IllegalArgumentException("unsupported exchange");
        JsonObject request = new JsonObject();
        request.addProperty("schemaVersion", 3);
        request.addProperty("playerId", player.toString());
        request.addProperty("context", context);
        int[] nodes = {0};
        for (String side : java.util.List.of("offering", "reward")) {
            var items = side.equals("offering") ? offering : reward;
            if (items == null || items.isEmpty() || items.size() > 54 || items.stream().anyMatch(ItemStack::isEmpty))
                throw new IllegalArgumentException("unsupported exchange");
            JsonArray stacks = new JsonArray();
            for (ItemStack item : items) stacks.add(stack(item, 0, nodes));
            request.add(side, stacks);
        }
        String json = request.toString();
        if (json.getBytes(java.nio.charset.StandardCharsets.UTF_8).length > 32768)
            throw new IllegalArgumentException("assessment limit");
        return json;
    }

    private static JsonObject stack(ItemStack item, int depth, int[] nodes) {
        if (depth > 8 || ++nodes[0] > 128 || item.getCount() < 1 || item.getCount() > 999999)
            throw new IllegalArgumentException("assessment limit");
        JsonObject result = new JsonObject();
        result.addProperty("id", BuiltInRegistries.ITEM.getKey(item.getItem()).toString());
        result.addProperty("count", Integer.toString(item.getCount()));
        // Any modified component, spawner state or container is unpriced conservatively.
        // Never serialize names, lore, NBT text or arbitrary components into a subprocess.
        if (!item.getComponentsPatch().isEmpty() || item.is(Items.SPAWNER) ||
                item.has(DataComponents.BLOCK_ENTITY_DATA) || item.has(DataComponents.CONTAINER) ||
                item.has(DataComponents.BUNDLE_CONTENTS)) {
            JsonObject components = new JsonObject();
            components.addProperty("unsupported", true);
            result.add("components", components);
        }
        JsonArray contents = new JsonArray();
        var container = item.get(DataComponents.CONTAINER);
        if (container != null) {
            for (var child : container.nonEmptyItems()) contents.add(stack(child.create(), depth + 1, nodes));
        }
        var bundle = item.get(DataComponents.BUNDLE_CONTENTS);
        if (bundle != null) {
            for (var child : bundle.items()) contents.add(stack(child.create(), depth + 1, nodes));
        }
        if (!contents.isEmpty()) result.add("contents", contents);
        return result;
    }
}
