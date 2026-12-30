package org.worldspeaker.administration;

import com.google.gson.JsonObject;
import net.minecraft.core.BlockPos;
import net.minecraft.core.registries.Registries;
import net.minecraft.nbt.NbtAccounter;
import net.minecraft.nbt.NbtIo;
import net.minecraft.resources.Identifier;
import net.minecraft.resources.ResourceKey;
import net.minecraft.server.MinecraftServer;
import net.minecraft.server.level.ServerPlayer;
import net.minecraft.server.players.NameAndId;
import net.minecraft.util.ProblemReporter;
import net.minecraft.world.level.storage.LevelData;
import net.minecraft.world.level.storage.LevelResource;
import net.minecraft.world.level.storage.TagValueInput;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.util.Set;

/** Explicit forced player respawn config, not teleport, death or world spawn. */
public final class SpawnAccess {
    private SpawnAccess() {}
    public static boolean handles(String operation) { return operation.equals("player.spawn.set"); }
    private static String text(JsonObject value, String key) {
        var field = value.get(key);
        if (field == null || !field.isJsonPrimitive() || !field.getAsJsonPrimitive().isString()) throw new IllegalArgumentException();
        return field.getAsString();
    }
    private static Identifier dimension(JsonObject args) {
        String id = text(args, "dimension");
        if (!id.matches("[a-z0-9_.-]+:[a-z0-9_./-]+") || id.length() > 96) throw new IllegalArgumentException();
        return Identifier.parse(id);
    }
    private static int coordinate(JsonObject point, String axis) {
        var field = point.get(axis);
        if (field == null || !field.isJsonPrimitive() || !field.getAsJsonPrimitive().isNumber()) throw new IllegalArgumentException();
        int value = field.getAsBigDecimal().intValueExact();
        if (Math.abs((long) value) > 29999984) throw new IllegalArgumentException();
        return value;
    }
    public static void validate(JsonObject args, NameAndId profile) {
        if (args == null || !args.keySet().equals(Set.of("player", "dimension", "position"))) throw new IllegalArgumentException();
        String player = text(args, "player");
        if (!player.equals(profile.id().toString()) && !player.equalsIgnoreCase(profile.name())) throw new IllegalArgumentException();
        dimension(args);
        var point = args.getAsJsonObject("position");
        if (point == null || !point.keySet().equals(Set.of("x", "y", "z"))) throw new IllegalArgumentException();
        for (String axis : Set.of("x", "y", "z")) coordinate(point, axis);
    }
    private static ServerPlayer.RespawnConfig destination(MinecraftServer server, JsonObject args) {
        var level = server.getLevel(ResourceKey.create(Registries.DIMENSION, dimension(args)));
        var point = args.getAsJsonObject("position");
        var pos = new BlockPos(coordinate(point, "x"), coordinate(point, "y"), coordinate(point, "z"));
        if (level == null || pos.getY() < level.getMinY() || pos.getY() >= level.getMaxY() ||
                !level.getWorldBorder().isWithinBounds(pos) || !level.hasChunkAt(pos))
            throw new IllegalArgumentException("spawn must be valid and already loaded");
        return new ServerPlayer.RespawnConfig(LevelData.RespawnData.of(level.dimension(), pos, 0, 0), true);
    }
    private static JsonObject encode(ServerPlayer.RespawnConfig config) {
        JsonObject value = new JsonObject(); value.addProperty("configured", config != null);
        if (config != null) {
            var data = config.respawnData(); var pos = data.pos();
            value.addProperty("dimension", data.dimension().identifier().toString());
            value.addProperty("x", pos.getX()); value.addProperty("y", pos.getY()); value.addProperty("z", pos.getZ());
            value.addProperty("forced", config.forced()); value.addProperty("yaw", data.yaw()); value.addProperty("pitch", data.pitch());
        }
        return value;
    }
    private static JsonObject saved(MinecraftServer server, ServerPlayer player) throws Exception {
        var file = server.getWorldPath(LevelResource.PLAYER_DATA_DIR).resolve(player.getUUID() + ".dat");
        if (!Files.isRegularFile(file, LinkOption.NOFOLLOW_LINKS) || Files.size(file) > 1024 * 1024)
            throw new IllegalArgumentException("saved spawn unavailable");
        var tag = NbtIo.readCompressed(file, NbtAccounter.create(2 * 1024 * 1024));
        if (!tag.contains("respawn")) return encode(null);
        var input = TagValueInput.create(ProblemReporter.DISCARDING, server.registryAccess(), tag);
        return encode(input.read("respawn", ServerPlayer.RespawnConfig.CODEC).orElseThrow());
    }
    public static void snapshot(MinecraftServer server, ServerPlayer player, JsonObject args, JsonObject state) throws Exception {
        state.add("spawnDestination", encode(destination(server, args)));
        state.add("respawn", encode(player.getRespawnConfig()));
        state.add("persistedRespawn", saved(server, player));
        state.add("spawnSourcePosition", TeleportationAccess.position(player.level().dimension().identifier().toString(), player.position()));
    }
    public static void apply(MinecraftServer server, ServerPlayer player, JsonObject args) {
        player.setRespawnPosition(destination(server, args), false);
    }
    public static boolean achieved(JsonObject before, JsonObject after) {
        return before.get("spawnDestination").equals(after.get("respawn")) &&
                after.get("respawn").equals(after.get("persistedRespawn")) &&
                before.get("spawnSourcePosition").equals(after.get("spawnSourcePosition")) &&
                before.get("inventoryRevision").equals(after.get("inventoryRevision")) &&
                before.get("gameMode").equals(after.get("gameMode"));
    }
}
