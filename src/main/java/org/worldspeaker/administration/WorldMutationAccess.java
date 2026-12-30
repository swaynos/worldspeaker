package org.worldspeaker.administration;

import com.google.gson.JsonObject;
import net.minecraft.core.Holder;
import net.minecraft.core.registries.Registries;
import net.minecraft.resources.Identifier;
import net.minecraft.resources.ResourceKey;
import net.minecraft.server.MinecraftServer;
import net.minecraft.server.level.ServerLevel;
import net.minecraft.world.clock.WorldClock;
import net.minecraft.world.level.Level;
import java.util.Set;

/** Tick-stable preconditions and independent observations for actual world APIs. */
public final class WorldMutationAccess {
    private WorldMutationAccess() {}
    static void preflight(MinecraftServer server, String operation, JsonObject snapshot, JsonObject args) {
        if (operation.equals("world.save")) WorldSaveAccess.prepare(server,snapshot.getAsJsonObject("state"));
        if (operation.equals("world.border.set")) BorderAccess.preflight(snapshot.getAsJsonObject("state"),args);
        if (operation.equals("world.spawn.set")) WorldSpawnAccess.preflight(snapshot.getAsJsonObject("state"));
        if (operation.equals("world.difficulty.set")) DifficultyAccess.preflight(snapshot.getAsJsonObject("state"));
    }
    static void validate(String operation, JsonObject args) {
        if (operation.equals("world.save")) { WorldSaveAccess.validate(args); return; }
        if (operation.equals("world.border.set")) { BorderAccess.validate(args); return; }
        if (operation.equals("world.spawn.set")) { WorldSpawnAccess.validate(args); return; }
        if (operation.equals("world.difficulty.set")) { DifficultyAccess.validate(args); return; }
        if (operation.equals("world.gamerule.set")) { GameruleAccess.validate(args); return; }
        if (!Set.of("world.time.set", "world.weather.set").contains(operation) || args == null) throw new IllegalArgumentException();
        var keys = new java.util.HashSet<>(operation.equals("world.time.set") ?
                Set.of("dimension", "ticks") : Set.of("dimension", "weather"));
        if (operation.equals("world.weather.set") && args.has("durationSeconds")) keys.add("durationSeconds");
        if (!args.keySet().equals(keys)) throw new IllegalArgumentException();
        String dimension = string(args, "dimension");
        if (!dimension.matches("[a-z0-9_.-]+:[a-z0-9_./-]+") || dimension.length() > 96) throw new IllegalArgumentException();
        if (operation.equals("world.time.set")) integer(args, "ticks", 0, Integer.MAX_VALUE);
        else {
            if (!Set.of("clear", "rain", "thunder").contains(string(args, "weather"))) throw new IllegalArgumentException();
            if (args.has("durationSeconds")) integer(args, "durationSeconds", 1, 1000000);
        }
    }
    private static ServerLevel level(MinecraftServer server, JsonObject args) {
        if (!server.isSameThread()) throw new IllegalArgumentException();
        ServerLevel level = server.getLevel(ResourceKey.create(Registries.DIMENSION, Identifier.parse(string(args, "dimension"))));
        if (level == null) throw new IllegalArgumentException("dimension unavailable");
        return level;
    }
    private static Holder<WorldClock> clock(ServerLevel level) { return level.dimensionType().defaultClock().orElseThrow(); }
    private static long revision(Object owner) {
        long revision = ((MutationRevisionAccess) owner).worldspeakerAdministration$revision();
        if (revision == Long.MAX_VALUE) throw new IllegalArgumentException("revision exhausted");
        return revision;
    }
    static JsonObject snapshot(MinecraftServer server, String operation, JsonObject args, JsonObject target, String epoch) throws Exception {
        if (operation.equals("world.save")) return WorldSaveAccess.snapshot(server,args,target,epoch);
        if (operation.equals("world.border.set")) return BorderAccess.snapshot(server,args,target,epoch);
        if (operation.equals("world.spawn.set")) return WorldSpawnAccess.snapshot(server, args, target, epoch);
        if (operation.equals("world.difficulty.set")) return DifficultyAccess.snapshot(server, args, target, epoch);
        if (operation.equals("world.gamerule.set")) return GameruleAccess.snapshot(server, args, target, epoch);
        validate(operation, args);
        ServerLevel level = level(server, args);
        JsonObject state = new JsonObject();
        state.addProperty("serverEpoch", epoch);
        state.addProperty("dimension", string(args, "dimension"));
        if (operation.equals("world.time.set")) {
            var holder = clock(level);
            var current = level.clockManager().getInstance(holder);
            state.addProperty("clock", holder.unwrapKey().orElseThrow().identifier().toString());
            state.addProperty("revision", revision(level.clockManager()));
            state.addProperty("rate", current.rate());
            state.addProperty("paused", current.isPaused());
        } else {
            if (!level.dimension().equals(Level.OVERWORLD) || !level.canHaveWeather())
                throw new IllegalArgumentException("weather is Overworld-scoped");
            var weather = server.getWeatherData();
            state.addProperty("weather", weather.isThundering() ? "thunder" : weather.isRaining() ? "rain" : "clear");
            state.addProperty("revision", revision(server));
        }
        JsonObject result = new JsonObject();
        result.add("target", target.deepCopy()); result.add("state", state);
        return result;
    }
    static JsonObject observation(MinecraftServer server, String operation, JsonObject args) throws Exception {
        if (operation.equals("world.save")) return WorldSaveAccess.observation(server);
        if (operation.equals("world.border.set")) return BorderAccess.observation(server,args);
        if (operation.equals("world.spawn.set")) return WorldSpawnAccess.observation(server, args);
        if (operation.equals("world.difficulty.set")) return DifficultyAccess.observation(server);
        if (operation.equals("world.gamerule.set")) return GameruleAccess.observation(server, args);
        ServerLevel level = level(server, args);
        JsonObject result = new JsonObject();
        result.addProperty("gameTime", level.getLevelData().getGameTime());
        if (operation.equals("world.time.set")) {
            var current = level.clockManager().getInstance(clock(level));
            result.addProperty("ticks", current.totalTicks());
            result.addProperty("rate", current.rate());
            result.addProperty("paused", current.isPaused());
            result.addProperty("revision", revision(level.clockManager()));
        } else {
            var weather = server.getWeatherData();
            result.addProperty("weather", weather.isThundering() ? "thunder" : weather.isRaining() ? "rain" : "clear");
            result.addProperty("clearTicks", weather.getClearWeatherTime());
            result.addProperty("rainTicks", weather.getRainTime());
            result.addProperty("thunderTicks", weather.getThunderTime());
            result.addProperty("revision", revision(server));
        }
        return result;
    }
    static void apply(MinecraftServer server, String operation, JsonObject args) throws Exception {
        if (operation.equals("world.save")) { WorldSaveAccess.apply(server); return; }
        if (operation.equals("world.border.set")) { BorderAccess.apply(server,args); return; }
        if (operation.equals("world.spawn.set")) { WorldSpawnAccess.apply(server, args); return; }
        if (operation.equals("world.difficulty.set")) { DifficultyAccess.apply(server, args); return; }
        if (operation.equals("world.gamerule.set")) { GameruleAccess.apply(server, args); return; }
        validate(operation, args);
        ServerLevel level = level(server, args);
        if (operation.equals("world.time.set")) {
            level.clockManager().setTotalTicks(clock(level), integer(args, "ticks", 0, Integer.MAX_VALUE));
            level.clockManager().setDirty();
        } else {
            String weather = string(args, "weather");
            int ticks = (args.has("durationSeconds") ? integer(args, "durationSeconds", 1, 1000000) : 300) * 20;
            server.setWeatherParameters(weather.equals("clear") ? ticks : 0, weather.equals("clear") ? 0 : ticks,
                    !weather.equals("clear"), weather.equals("thunder"));
            server.getWeatherData().setDirty();
        }
        server.getDataStorage().saveAndJoin();
    }
    static boolean achieved(String operation, JsonObject args, JsonObject observation) {
        if (operation.equals("world.save")) return WorldSaveAccess.achieved(observation);
        if (operation.equals("world.border.set")) return BorderAccess.achieved(args,observation);
        if (operation.equals("world.spawn.set")) return WorldSpawnAccess.achieved(observation);
        if (operation.equals("world.difficulty.set")) return DifficultyAccess.achieved(args, observation);
        if (operation.equals("world.gamerule.set")) return GameruleAccess.achieved(args, observation);
        return operation.equals("world.time.set") ? observation.get("ticks").getAsLong() == integer(args, "ticks", 0, Integer.MAX_VALUE) :
                string(observation, "weather").equals(string(args, "weather"));
    }
    private static int integer(JsonObject args, String key, int minimum, int maximum) {
        var value = args.get(key);
        if (value == null || !value.isJsonPrimitive() || !value.getAsJsonPrimitive().isNumber()) throw new IllegalArgumentException();
        int result = value.getAsBigDecimal().intValueExact();
        if (result < minimum || result > maximum) throw new IllegalArgumentException();
        return result;
    }
    private static String string(JsonObject object, String key) {
        var value = object.get(key);
        if (value == null || !value.isJsonPrimitive() || !value.getAsJsonPrimitive().isString()) throw new IllegalArgumentException();
        return value.getAsString();
    }
}
