package org.worldspeaker.administration;

import com.google.gson.JsonObject;
import net.minecraft.core.BlockPos;
import net.minecraft.core.registries.Registries;
import net.minecraft.resources.Identifier;
import net.minecraft.resources.ResourceKey;
import net.minecraft.server.MinecraftServer;
import net.minecraft.server.level.ServerLevel;
import net.minecraft.server.level.ServerPlayer;
import net.minecraft.server.players.NameAndId;
import net.minecraft.world.phys.Vec3;
import java.util.Set;
import java.util.UUID;

public final class TeleportationAccess {
    private TeleportationAccess() {}
    static boolean handles(String operation) { return Set.of("player.teleport", "player.teleport_to_player").contains(operation); }
    static void validate(String operation, JsonObject args, NameAndId profile) {
        if (args == null || !args.keySet().equals(operation.equals("player.teleport") ?
                Set.of("player", "dimension", "position") : Set.of("player", "destination"))) throw new IllegalArgumentException();
        String player = string(args, "player");
        if (!player.equals(profile.id().toString()) && !player.equalsIgnoreCase(profile.name())) throw new IllegalArgumentException();
        if (operation.equals("player.teleport")) {
            identifier(string(args, "dimension"));
            JsonObject position = args.getAsJsonObject("position");
            if (position == null || !position.keySet().equals(Set.of("x", "y", "z"))) throw new IllegalArgumentException();
            for (String axis : Set.of("x", "y", "z")) coordinate(position, axis);
        } else if (!string(args, "destination").matches("(?:[A-Za-z0-9_]{1,16}|[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})"))
            throw new IllegalArgumentException();
    }
    static JsonObject destination(MinecraftServer server, String operation, JsonObject args) {
        ServerLevel level;
        Vec3 point;
        JsonObject result = new JsonObject();
        if (operation.equals("player.teleport")) {
            level = server.getLevel(ResourceKey.create(Registries.DIMENSION, identifier(string(args, "dimension"))));
            var p = args.getAsJsonObject("position");
            point = new Vec3(coordinate(p, "x"), coordinate(p, "y"), coordinate(p, "z"));
        } else {
            String selected = string(args, "destination");
            ServerPlayer other = selected.contains("-") ? server.getPlayerList().getPlayer(UUID.fromString(selected)) :
                    server.getPlayerList().getPlayer(selected);
            if (other == null || other.connection == null || !other.connection.isAcceptingMessages() || other.isRemoved())
                throw new IllegalArgumentException("destination player unavailable");
            level = other.level();
            point = other.position();
            result.addProperty("playerId", other.getUUID().toString());
            result.addProperty("playerSession", PlayerMutationAccess.session(other));
        }
        if (level == null || point.y < level.getMinY() || point.y >= level.getMaxY() ||
                !level.getWorldBorder().isWithinBounds(point) || !level.hasChunkAt(BlockPos.containing(point)))
            throw new IllegalArgumentException("destination must be valid and already loaded");
        result.addProperty("dimension", level.dimension().identifier().toString());
        result.addProperty("x", point.x); result.addProperty("y", point.y); result.addProperty("z", point.z);
        return result;
    }
    static void apply(MinecraftServer server, ServerPlayer player, JsonObject destination) {
        ServerLevel level = server.getLevel(ResourceKey.create(Registries.DIMENSION, identifier(string(destination, "dimension"))));
        if (!player.teleportTo(level, destination.get("x").getAsDouble(), destination.get("y").getAsDouble(),
                destination.get("z").getAsDouble(), Set.of(), player.getYRot(), player.getXRot(), false))
            throw new IllegalArgumentException("teleport not applied");
    }
    static boolean at(JsonObject position, JsonObject destination) {
        return string(position, "dimension").equals(string(destination, "dimension")) &&
                Set.of("x", "y", "z").stream().allMatch(axis ->
                        Math.abs(position.get(axis).getAsDouble() - destination.get(axis).getAsDouble()) <= 0.000001);
    }
    static JsonObject position(String dimension, Vec3 position) {
        JsonObject result = new JsonObject();
        result.addProperty("dimension", dimension);
        result.addProperty("x", position.x); result.addProperty("y", position.y); result.addProperty("z", position.z);
        return result;
    }
    private static Identifier identifier(String value) {
        if (value.length() > 96 || !value.matches("[a-z0-9_.-]+:[a-z0-9_./-]+")) throw new IllegalArgumentException();
        return Identifier.parse(value);
    }
    private static double coordinate(JsonObject position, String axis) {
        var value = position.get(axis);
        if (!value.isJsonPrimitive() || !value.getAsJsonPrimitive().isNumber()) throw new IllegalArgumentException();
        double number = value.getAsDouble();
        if (!Double.isFinite(number) || Math.abs(number) > 29999984) throw new IllegalArgumentException();
        return number;
    }
    private static String string(JsonObject object, String key) {
        var value = object.get(key);
        if (value == null || !value.isJsonPrimitive() || !value.getAsJsonPrimitive().isString()) throw new IllegalArgumentException();
        return value.getAsString();
    }
}
