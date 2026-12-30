package org.worldspeaker.administration;

import com.google.gson.JsonObject;
import net.minecraft.core.BlockPos;
import net.minecraft.core.registries.Registries;
import net.minecraft.nbt.NbtAccounter;
import net.minecraft.nbt.NbtIo;
import net.minecraft.resources.Identifier;
import net.minecraft.resources.ResourceKey;
import net.minecraft.server.MinecraftServer;
import net.minecraft.util.ProblemReporter;
import net.minecraft.world.level.storage.LevelData;
import net.minecraft.world.level.storage.LevelResource;
import net.minecraft.world.level.storage.TagValueInput;
import org.worldspeaker.administration.mixin.ServerStorageAccessor;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.util.Set;

/** One server-global default spawn with an explicit destination dimension. */
public final class WorldSpawnAccess {
    private WorldSpawnAccess() {}
    private static Identifier dimension(JsonObject args) {
        var value = args.get("dimension");
        if (value == null || !value.isJsonPrimitive() || !value.getAsJsonPrimitive().isString())
            throw new IllegalArgumentException();
        String id = value.getAsString();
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
    static void validate(JsonObject args) {
        if (args == null || !args.keySet().equals(Set.of("dimension","position"))) throw new IllegalArgumentException();
        dimension(args);
        var point = args.getAsJsonObject("position");
        if (point == null || !point.keySet().equals(Set.of("x","y","z"))) throw new IllegalArgumentException();
        for (String axis : Set.of("x","y","z")) coordinate(point, axis);
    }
    private static LevelData.RespawnData destination(MinecraftServer server, JsonObject args) {
        validate(args);
        if (!server.isSameThread()) throw new IllegalArgumentException();
        var level = server.getLevel(ResourceKey.create(Registries.DIMENSION, dimension(args)));
        var point = args.getAsJsonObject("position");
        var pos = new BlockPos(coordinate(point,"x"),coordinate(point,"y"),coordinate(point,"z"));
        if (level == null || pos.getY() < level.getMinY() || pos.getY() >= level.getMaxY() ||
                !level.getWorldBorder().isWithinBounds(pos) || !level.hasChunkAt(pos))
            throw new IllegalArgumentException("world spawn must be valid and already loaded");
        return LevelData.RespawnData.of(level.dimension(), pos, 0, 0);
    }
    private static JsonObject encode(LevelData.RespawnData value) {
        JsonObject result = new JsonObject();
        result.addProperty("dimension",value.dimension().identifier().toString());
        result.addProperty("x",value.pos().getX()); result.addProperty("y",value.pos().getY()); result.addProperty("z",value.pos().getZ());
        result.addProperty("yaw",value.yaw()); result.addProperty("pitch",value.pitch());
        return result;
    }
    static JsonObject observation(MinecraftServer server, JsonObject args) throws Exception {
        var destination = destination(server,args);
        var owner = server.getWorldData().overworldData();
        long revision = ((WorldSpawnRevisionAccess) owner).worldspeakerAdministration$spawnRevision();
        if (revision == Long.MAX_VALUE) throw new IllegalArgumentException("spawn revision exhausted");
        var file = server.getWorldPath(LevelResource.LEVEL_DATA_FILE);
        if (!Files.isRegularFile(file, LinkOption.NOFOLLOW_LINKS) || Files.size(file) > 8 * 1024 * 1024)
            throw new IllegalArgumentException("saved world spawn unavailable");
        var data = NbtIo.readCompressed(file, NbtAccounter.create(16 * 1024 * 1024)).getCompoundOrEmpty("Data");
        var input = TagValueInput.create(ProblemReporter.DISCARDING,server.registryAccess(),data);
        var saved = input.read("spawn",LevelData.RespawnData.CODEC).orElseThrow();
        JsonObject state = new JsonObject();
        state.addProperty("scope","server"); state.addProperty("revision",revision);
        state.add("spawnDestination",encode(destination));
        state.add("configuredSpawn",encode(owner.getRespawnData()));
        state.add("effectiveSpawn",encode(server.getRespawnData()));
        state.add("savedSpawn",encode(saved));
        return state;
    }
    static JsonObject snapshot(MinecraftServer server, JsonObject args, JsonObject target, String epoch) throws Exception {
        var state = observation(server,args); state.addProperty("serverEpoch",epoch);
        JsonObject result = new JsonObject(); result.add("target",target.deepCopy()); result.add("state",state); return result;
    }
    static void preflight(JsonObject state) {
        if (!state.get("configuredSpawn").equals(state.get("effectiveSpawn")) ||
                !state.get("configuredSpawn").equals(state.get("savedSpawn")))
            throw new IllegalArgumentException("world spawn baseline is unsynchronized or adjusted");
    }
    static void apply(MinecraftServer server, JsonObject args) throws Exception {
        preflight(observation(server,args));
        server.setRespawnData(destination(server,args));
        var profile = server.getSingleplayerProfile();
        ((ServerStorageAccessor) server).worldspeakerAdministration$storage().saveDataTag(server.getWorldData(),
                profile == null ? null : profile.id());
    }
    static boolean achieved(JsonObject state) {
        return state.get("spawnDestination").equals(state.get("configuredSpawn")) &&
                state.get("configuredSpawn").equals(state.get("effectiveSpawn")) &&
                state.get("configuredSpawn").equals(state.get("savedSpawn"));
    }
}
