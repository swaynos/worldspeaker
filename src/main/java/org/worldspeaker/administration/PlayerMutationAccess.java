package org.worldspeaker.administration;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import com.mojang.serialization.JsonOps;
import net.minecraft.core.registries.BuiltInRegistries;
import net.minecraft.nbt.NbtAccounter;
import net.minecraft.nbt.NbtIo;
import net.minecraft.resources.Identifier;
import net.minecraft.resources.RegistryOps;
import net.minecraft.server.MinecraftServer;
import net.minecraft.server.level.ServerPlayer;
import net.minecraft.server.players.NameAndId;
import net.minecraft.util.ProblemReporter;
import net.minecraft.world.ItemStackWithSlot;
import net.minecraft.world.item.ItemStack;
import net.minecraft.world.level.GameType;
import net.minecraft.world.level.storage.LevelResource;
import net.minecraft.world.level.storage.TagValueInput;
import net.minecraft.world.phys.Vec3;
import org.worldspeaker.administration.mixin.PlayerListSaveInvoker;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.security.MessageDigest;
import java.util.HexFormat;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import java.util.WeakHashMap;

/** Typed player mutations; no fixture creation, arbitrary commands or implicit item drops. */
public final class PlayerMutationAccess {
    private static final WeakHashMap<ServerPlayer, String> SESSIONS = new WeakHashMap<>();
    private PlayerMutationAccess() {}

    public static void validate(String operation, JsonObject args, NameAndId profile) {
        if (SpawnAccess.handles(operation)) { SpawnAccess.validate(args, profile); return; }
        if (EffectAccess.handles(operation)) { EffectAccess.validate(operation, args, profile); return; }
        if (ExperienceAccess.handles(operation)) { ExperienceAccess.validate(operation, args, profile); return; }
        if (TeleportationAccess.handles(operation)) { TeleportationAccess.validate(operation, args, profile); return; }
        if (!Set.of("player.gamemode", "inventory.give", "inventory.remove", "inventory.clear").contains(operation) || args == null ||
                !args.keySet().equals(operation.equals("player.gamemode") ? Set.of("player", "mode") :
                        operation.equals("inventory.clear") ? Set.of("player") : Set.of("player", "item", "count")))
            throw new IllegalArgumentException();
        String player = string(args, "player");
        if (!player.equals(profile.id().toString()) && !player.equalsIgnoreCase(profile.name()))
            throw new IllegalArgumentException();
        if (operation.equals("player.gamemode")) mode(args);
        else if (!operation.equals("inventory.clear")) {
            String item = string(args, "item");
            if (!item.matches("[a-z0-9_.-]+:[a-z0-9_./-]+") || item.length() > 96) throw new IllegalArgumentException();
            count(args);
            template(args);
        }
    }
    static String session(ServerPlayer player) {
        return SESSIONS.computeIfAbsent(player, ignored -> UUID.randomUUID().toString());
    }

    private static ServerPlayer live(MinecraftServer server, NameAndId profile) {
        ServerPlayer player = server.getPlayerList().getPlayer(profile.id());
        if (!server.isSameThread() || player == null || !new NameAndId(player.getGameProfile()).equals(profile) ||
                player.connection == null || !player.connection.isAcceptingMessages() || player.isRemoved())
            throw new IllegalArgumentException("player unavailable");
        return player;
    }

    public static JsonObject snapshot(MinecraftServer server, NameAndId profile, String operation,
                                      JsonObject args, JsonObject target, String epoch) throws Exception {
        validate(operation, args, profile);
        ServerPlayer player = live(server, profile);
        JsonObject subject = new JsonObject();
        subject.addProperty("id", profile.id().toString());
        subject.addProperty("name", profile.name());
        JsonObject state = new JsonObject();
        state.addProperty("serverEpoch", epoch);
        state.addProperty("playerSession", session(player));
        state.add("profile", subject);
        state.addProperty("gameMode", player.gameMode().getName());
        JsonArray inventory = new JsonArray();
        var ops = RegistryOps.create(JsonOps.INSTANCE, server.registryAccess());
        if (player.getInventory().getContainerSize() > 128) throw new IllegalArgumentException();
        for (int slot = 0; slot < player.getInventory().getContainerSize(); slot++) {
            ItemStack stack = player.getInventory().getItem(slot);
            if (stack.isEmpty()) inventory.add("empty");
            else inventory.add(ItemStack.CODEC.encodeStart(ops, stack).getOrThrow());
        }
        state.addProperty("inventoryRevision", HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256")
                .digest(inventory.toString().getBytes(StandardCharsets.UTF_8))));
        var saved = saved(server, profile);
        state.addProperty("persistedGameMode", saved == null ? -1 : saved.mode);
        if (SpawnAccess.handles(operation)) SpawnAccess.snapshot(server, player, args, state);
        if (EffectAccess.handles(operation)) EffectAccess.snapshot(server, player, state);
        if (ExperienceAccess.handles(operation)) {
            state.add("experience", ExperienceAccess.current(player));
            state.add("persistedExperience", saved == null ? new JsonObject() : saved.experience);
        }
        if (TeleportationAccess.handles(operation)) {
            state.addProperty("sourceDimension", player.level().dimension().identifier().toString());
            state.add("destination", TeleportationAccess.destination(server, operation, args));
        }
        if (operation.equals("inventory.give") || operation.equals("inventory.remove")) {
            ItemStack template = template(args);
            long capacity = 0, matching = 0;
            for (int slot = 0; slot < 36; slot++) {
                ItemStack stack = player.getInventory().getItem(slot);
                if (stack.isEmpty()) capacity += template.getMaxStackSize();
                else if (ItemStack.isSameItemSameComponents(stack, template)) {
                    matching += stack.getCount();
                    capacity += Math.max(0, template.getMaxStackSize() - stack.getCount());
                }
            }
            state.addProperty("item", string(args, "item"));
            state.addProperty("matchingCount", matching);
            state.addProperty("capacity", capacity);
            state.addProperty("persistedMatchingCount", saved == null ? -1 : saved.items.stream()
                    .filter(entry -> entry.slot() >= 0 && entry.slot() < 36 &&
                            ItemStack.isSameItemSameComponents(entry.stack(), template))
                    .mapToLong(entry -> entry.stack().getCount()).sum());
        }
        if (destructive(operation)) {
            var main = main(player);
            var persisted = new java.util.ArrayList<ItemStack>();
            for (int slot = 0; slot < 36; slot++) persisted.add(ItemStack.EMPTY);
            if (saved != null) for (var entry : saved.items)
                if (entry.slot() >= 0 && entry.slot() < 36) {
                    if (!persisted.get(entry.slot()).isEmpty()) throw new IllegalArgumentException("duplicate saved slot");
                    persisted.set(entry.slot(), entry.stack());
                }
            state.addProperty("inventoryScope", "main_36");
            var other = new java.util.ArrayList<ItemStack>();
            for (int slot = 36; slot < player.getInventory().getContainerSize(); slot++)
                other.add(player.getInventory().getItem(slot).copy());
            state.addProperty("otherInventoryRevision", revision(other, server));
            state.addProperty("mainInventoryRevision", revision(main, server));
            state.addProperty("persistedMainInventoryRevision", saved == null ? "" : revision(persisted, server));
            state.addProperty("expectedMainInventoryRevision", revision(operation.equals("inventory.remove") &&
                    state.get("matchingCount").getAsLong() < count(args) ? main : planned(main, operation, args), server));
        }
        JsonObject result = new JsonObject();
        result.add("target", target.deepCopy());
        result.add("state", state);
        return result;
    }

    public static void preflight(JsonObject snapshot, String operation, JsonObject args) {
        if (EffectAccess.handles(operation)) EffectAccess.preflight(snapshot.getAsJsonObject("state"), operation, args);
        if (ExperienceAccess.handles(operation))
            ExperienceAccess.plan(snapshot.getAsJsonObject("state").getAsJsonObject("experience"), operation, args);
        if (operation.equals("inventory.give") &&
                snapshot.getAsJsonObject("state").get("capacity").getAsLong() < count(args))
            throw new IllegalArgumentException("insufficient inventory capacity");
        if (operation.equals("inventory.remove") &&
                snapshot.getAsJsonObject("state").get("matchingCount").getAsLong() < count(args))
            throw new IllegalArgumentException("insufficient matching inventory");
    }

    public static void apply(MinecraftServer server, NameAndId profile, String operation, JsonObject args) throws Exception {
        validate(operation, args, profile);
        ServerPlayer player = live(server, profile);
        if (TeleportationAccess.handles(operation))
            TeleportationAccess.apply(server, player, TeleportationAccess.destination(server, operation, args));
        else if (SpawnAccess.handles(operation)) SpawnAccess.apply(server, player, args);
        else if (EffectAccess.handles(operation)) EffectAccess.apply(player, operation, args);
        else if (ExperienceAccess.handles(operation)) ExperienceAccess.apply(player, operation, args);
        else if (operation.equals("player.gamemode")) player.setGameMode(mode(args));
        else if (destructive(operation)) {
            var after = planned(main(player), operation, args);
            for (int slot = 0; slot < 36; slot++) player.getInventory().setItem(slot, after.get(slot));
            player.getInventory().setChanged();
            player.inventoryMenu.broadcastChanges();
        } else {
            ItemStack template = template(args);
            java.util.ArrayList<ItemStack> after = new java.util.ArrayList<>();
            int remaining = count(args);
            for (int slot = 0; slot < 36; slot++) after.add(player.getInventory().getItem(slot).copy());
            // Merge first; only identical baseline components may share a stack.
            for (int pass = 0; pass < 2; pass++) for (int slot = 0; slot < 36 && remaining > 0; slot++) {
                ItemStack stack = after.get(slot);
                boolean eligible = pass == 0 ? !stack.isEmpty() && ItemStack.isSameItemSameComponents(stack, template) :
                        stack.isEmpty();
                if (!eligible) continue;
                int available = template.getMaxStackSize() - (stack.isEmpty() ? 0 : stack.getCount());
                int moved = Math.min(Math.max(0, available), remaining);
                if (moved == 0) continue;
                if (stack.isEmpty()) { stack = template.copy(); stack.setCount(moved); after.set(slot, stack); }
                else stack.setCount(stack.getCount() + moved);
                remaining -= moved;
            }
            if (remaining != 0) throw new IllegalArgumentException("insufficient inventory capacity");
            for (int slot = 0; slot < 36; slot++) player.getInventory().setItem(slot, after.get(slot));
            player.getInventory().setChanged();
            player.inventoryMenu.broadcastChanges();
        }
        // Persist through Minecraft's player-data owner, not a separate file writer.
        ((PlayerListSaveInvoker) (Object) server.getPlayerList()).worldspeakerAdministration$savePlayer(player);
    }

    public static boolean achieved(JsonObject before, JsonObject after, String operation, JsonObject args,
                                   JsonObject observation) {
        JsonObject a = before.getAsJsonObject("state"), b = after.getAsJsonObject("state");
        if (!a.get("playerSession").equals(b.get("playerSession"))) return false;
        if (SpawnAccess.handles(operation)) return SpawnAccess.achieved(a, b);
        if (EffectAccess.handles(operation)) return EffectAccess.achieved(a, b, operation, args, observation);
        if (ExperienceAccess.handles(operation))
            return ExperienceAccess.plan(a.getAsJsonObject("experience"), operation, args).equals(b.get("experience")) &&
                    b.get("experience").equals(b.get("persistedExperience")) &&
                    a.get("inventoryRevision").equals(b.get("inventoryRevision")) &&
                    a.get("gameMode").equals(b.get("gameMode"));
        if (TeleportationAccess.handles(operation))
            return a.get("inventoryRevision").equals(b.get("inventoryRevision")) &&
                    a.get("gameMode").equals(b.get("gameMode")) &&
                    TeleportationAccess.at(observation.getAsJsonObject("live"), a.getAsJsonObject("destination")) &&
                    TeleportationAccess.at(observation.getAsJsonObject("saved"), a.getAsJsonObject("destination"));
        if (operation.equals("player.gamemode"))
            return string(b, "gameMode").equals(string(args, "mode")) &&
                    b.get("persistedGameMode").getAsInt() == mode(args).getId() &&
                    a.get("inventoryRevision").equals(b.get("inventoryRevision"));
        if (destructive(operation))
            return a.get("expectedMainInventoryRevision").equals(b.get("mainInventoryRevision")) &&
                    b.get("mainInventoryRevision").equals(b.get("persistedMainInventoryRevision")) &&
                    a.get("otherInventoryRevision").equals(b.get("otherInventoryRevision")) &&
                    a.get("gameMode").equals(b.get("gameMode")) &&
                    a.get("persistedGameMode").equals(b.get("persistedGameMode"));
        long wanted = a.get("matchingCount").getAsLong() + count(args);
        return b.get("matchingCount").getAsLong() == wanted && b.get("persistedMatchingCount").getAsLong() == wanted &&
                a.get("gameMode").equals(b.get("gameMode"));
    }

    private static boolean destructive(String operation) {
        return operation.equals("inventory.remove") || operation.equals("inventory.clear");
    }
    private static java.util.ArrayList<ItemStack> main(ServerPlayer player) {
        if (player.getInventory().getContainerSize() < 36) throw new IllegalArgumentException("main inventory unavailable");
        var stacks = new java.util.ArrayList<ItemStack>();
        for (int slot = 0; slot < 36; slot++) stacks.add(player.getInventory().getItem(slot).copy());
        return stacks;
    }
    private static List<ItemStack> planned(List<ItemStack> before, String operation, JsonObject args) {
        var after = new java.util.ArrayList<ItemStack>();
        for (var stack : before) after.add(stack.copy());
        if (operation.equals("inventory.clear")) {
            for (int slot = 0; slot < 36; slot++) after.set(slot, ItemStack.EMPTY);
        } else {
            ItemStack template = template(args);
            int remaining = count(args);
            for (var stack : after) if (ItemStack.isSameItemSameComponents(stack, template)) {
                int moved = Math.min(remaining, stack.getCount());
                stack.shrink(moved); remaining -= moved;
            }
            if (remaining != 0) throw new IllegalArgumentException("insufficient matching inventory");
        }
        return after;
    }
    private static String revision(List<ItemStack> stacks, MinecraftServer server) throws Exception {
        JsonArray encoded = new JsonArray();
        var ops = RegistryOps.create(JsonOps.INSTANCE, server.registryAccess());
        for (var stack : stacks) {
            if (stack.isEmpty()) encoded.add("empty");
            else encoded.add(ItemStack.CODEC.encodeStart(ops, stack).getOrThrow());
        }
        return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256")
                .digest(encoded.toString().getBytes(StandardCharsets.UTF_8)));
    }

    public static JsonObject observation(MinecraftServer server, NameAndId profile, String operation) throws Exception {
        JsonObject result = new JsonObject();
        if (EffectAccess.handles(operation)) return EffectAccess.observation(server, live(server, profile));
        if (!TeleportationAccess.handles(operation)) return result;
        ServerPlayer player = live(server, profile);
        Saved saved = saved(server, profile);
        if (saved == null || saved.position == null) throw new IllegalArgumentException("saved position unavailable");
        result.add("live", TeleportationAccess.position(player.level().dimension().identifier().toString(), player.position()));
        result.add("saved", TeleportationAccess.position(saved.dimension, saved.position));
        return result;
    }
    private record Saved(int mode, List<ItemStackWithSlot> items, String dimension, Vec3 position, JsonObject experience) {}
    private static Saved saved(MinecraftServer server, NameAndId profile) throws Exception {
        var path = server.getWorldPath(LevelResource.PLAYER_DATA_DIR).resolve(profile.id() + ".dat");
        if (!Files.exists(path, LinkOption.NOFOLLOW_LINKS)) return null;
        if (!Files.isRegularFile(path, LinkOption.NOFOLLOW_LINKS) || Files.size(path) > 1024 * 1024)
            throw new IllegalArgumentException("player data unavailable");
        var tag = NbtIo.readCompressed(path, NbtAccounter.create(2 * 1024 * 1024));
        var input = TagValueInput.create(ProblemReporter.DISCARDING, server.registryAccess(), tag);
        return new Saved(tag.getIntOr("playerGameType", -1), input.listOrEmpty("Inventory", ItemStackWithSlot.CODEC).stream().toList(),
                 tag.getStringOr(ServerPlayer.TAG_DIMENSION, ""), input.read("Pos", Vec3.CODEC).orElse(null),
                 ExperienceAccess.saved(tag));
    }

    private static GameType mode(JsonObject args) {
        String mode = string(args, "mode");
        if (!Set.of("survival", "creative", "adventure", "spectator").contains(mode)) throw new IllegalArgumentException();
        return GameType.byName(mode);
    }
    private static int count(JsonObject args) {
        if (!args.get("count").isJsonPrimitive() || !args.get("count").getAsJsonPrimitive().isNumber())
            throw new IllegalArgumentException();
        int count = args.get("count").getAsBigDecimal().intValueExact();
        if (count <= 0) throw new IllegalArgumentException();
        return count;
    }
    private static ItemStack template(JsonObject args) {
        var item = BuiltInRegistries.ITEM.getOptional(Identifier.parse(string(args, "item"))).orElseThrow();
        ItemStack stack = new ItemStack(item);
        if (stack.isEmpty()) throw new IllegalArgumentException();
        return stack;
    }
    private static String string(JsonObject object, String key) {
        var value = object.get(key);
        if (value == null || !value.isJsonPrimitive() || !value.getAsJsonPrimitive().isString()) throw new IllegalArgumentException();
        return value.getAsString();
    }
}
