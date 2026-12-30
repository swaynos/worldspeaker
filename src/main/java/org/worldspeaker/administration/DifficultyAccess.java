package org.worldspeaker.administration;

import com.google.gson.JsonObject;
import net.minecraft.nbt.NbtAccounter;
import net.minecraft.nbt.NbtIo;
import net.minecraft.server.MinecraftServer;
import net.minecraft.server.dedicated.DedicatedServer;
import net.minecraft.util.ProblemReporter;
import net.minecraft.world.Difficulty;
import net.minecraft.world.level.LevelSettings;
import net.minecraft.world.level.storage.LevelResource;
import net.minecraft.world.level.storage.TagValueInput;
import org.worldspeaker.administration.mixin.ServerSettingsAccessor;
import org.worldspeaker.administration.mixin.ServerStorageAccessor;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.HexFormat;
import java.util.Properties;
import java.util.Set;

/** Fixed server-global world difficulty; no unlocking or infrastructure API. */
public final class DifficultyAccess {
    private DifficultyAccess() {}
    private static Difficulty parse(String value) {
        return switch (value) {
            case "peaceful", "0" -> Difficulty.PEACEFUL;
            case "easy", "1" -> Difficulty.EASY;
            case "normal", "2" -> Difficulty.NORMAL;
            case "hard", "3" -> Difficulty.HARD;
            default -> throw new IllegalArgumentException("difficulty unavailable");
        };
    }
    private static String name(Difficulty value) { return new String[]{"peaceful","easy","normal","hard"}[value.getId()]; }
    static void validate(JsonObject args) {
        if (args == null || !args.keySet().equals(Set.of("difficulty")) || !args.get("difficulty").isJsonPrimitive() ||
                !args.get("difficulty").getAsJsonPrimitive().isString() ||
                !Set.of("peaceful","easy","normal","hard").contains(args.get("difficulty").getAsString()))
            throw new IllegalArgumentException();
    }
    private static Properties properties(MinecraftServer server) throws Exception {
        var path = server.getServerDirectory().resolve("server.properties");
        if (!Files.isRegularFile(path, LinkOption.NOFOLLOW_LINKS) || Files.size(path) > 1024 * 1024)
            throw new IllegalArgumentException("server settings unavailable");
        Properties result = new Properties();
        try (var input = Files.newInputStream(path)) { result.load(input); }
        return result;
    }
    private static String revision(Properties properties) throws Exception {
        JsonObject ordered = new JsonObject();
        properties.stringPropertyNames().stream().sorted().forEach(key -> ordered.addProperty(key, properties.getProperty(key)));
        return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256")
                .digest(ordered.toString().getBytes(StandardCharsets.UTF_8)));
    }
    static JsonObject observation(MinecraftServer server) throws Exception {
        if (!server.isSameThread() || !(server instanceof DedicatedServer dedicated)) throw new IllegalArgumentException("dedicated server required");
        var world = server.getWorldData();
        long revision = ((MutationRevisionAccess) world).worldspeakerAdministration$revision();
        if (revision == Long.MAX_VALUE) throw new IllegalArgumentException("revision exhausted");
        var file = server.getWorldPath(LevelResource.LEVEL_DATA_FILE);
        if (!Files.isRegularFile(file, LinkOption.NOFOLLOW_LINKS) || Files.size(file) > 8 * 1024 * 1024)
            throw new IllegalArgumentException("saved difficulty unavailable");
        var tag = NbtIo.readCompressed(file, NbtAccounter.create(16 * 1024 * 1024)).getCompoundOrEmpty("Data");
        var input = TagValueInput.create(ProblemReporter.DISCARDING, server.registryAccess(), tag);
        var saved = input.read("difficulty_settings", LevelSettings.DifficultySettings.CODEC).orElseThrow();
        var disk = properties(server);
        var cached = ((ServerSettingsAccessor) (Object) dedicated.getProperties()).worldspeakerAdministration$properties();
        JsonObject result = new JsonObject();
        result.addProperty("scope", "server"); result.addProperty("revision", revision);
        result.addProperty("difficulty", name(world.getDifficulty()));
        result.addProperty("locked", world.isDifficultyLocked()); result.addProperty("hardcore", world.isHardcore());
        result.addProperty("savedDifficulty", name(saved.difficulty()));
        result.addProperty("savedLocked", saved.locked()); result.addProperty("savedHardcore", saved.hardcore());
        result.addProperty("configuredDifficulty", name(parse(disk.getProperty("difficulty", ""))));
        result.addProperty("cachedSettingsCurrent", disk.equals(cached));
        result.addProperty("startupManaged", System.getenv("DIFFICULTY") != null);
        result.addProperty("propertiesRevision", revision(disk));
        JsonObject dimensions = new JsonObject();
        for (var level : server.getAllLevels()) dimensions.addProperty(level.dimension().identifier().toString(), name(level.getDifficulty()));
        result.add("dimensions", dimensions);
        return result;
    }
    static JsonObject snapshot(MinecraftServer server, JsonObject args, JsonObject target, String epoch) throws Exception {
        validate(args);
        var state = observation(server); state.addProperty("serverEpoch", epoch);
        JsonObject result = new JsonObject(); result.add("target", target.deepCopy()); result.add("state", state);
        return result;
    }
    static void preflight(JsonObject state) {
        if (state.get("locked").getAsBoolean() || state.get("hardcore").getAsBoolean() ||
                state.get("startupManaged").getAsBoolean() || !state.get("cachedSettingsCurrent").getAsBoolean() ||
                !state.get("difficulty").equals(state.get("savedDifficulty")) ||
                !state.get("difficulty").equals(state.get("configuredDifficulty")) ||
                !state.get("locked").equals(state.get("savedLocked")) ||
                !state.get("hardcore").equals(state.get("savedHardcore")))
            throw new IllegalArgumentException("difficulty is locked, externally managed or unsynchronized");
    }
    static void apply(MinecraftServer server, JsonObject args) throws Exception {
        validate(args); preflight(observation(server));
        var before = properties(server);
        var wanted = parse(args.get("difficulty").getAsString());
        // Native dedicated-server owner changes its single typed setting and live
        // world difficulty. No direct server.properties writer or command string.
        ((DedicatedServer) server).setDifficulty(wanted);
        var profile = server.getSingleplayerProfile();
        ((ServerStorageAccessor) server).worldspeakerAdministration$storage().saveDataTag(server.getWorldData(),
                profile == null ? null : profile.id());
        before.setProperty("difficulty", name(wanted));
        if (!before.equals(properties(server))) throw new IllegalArgumentException("unrelated settings changed");
    }
    static boolean achieved(JsonObject args, JsonObject observed) {
        String wanted = args.get("difficulty").getAsString();
        return wanted.equals(observed.get("difficulty").getAsString()) &&
                wanted.equals(observed.get("savedDifficulty").getAsString()) &&
                wanted.equals(observed.get("configuredDifficulty").getAsString()) &&
                !observed.get("locked").getAsBoolean() && !observed.get("hardcore").getAsBoolean() &&
                !observed.get("savedLocked").getAsBoolean() && !observed.get("savedHardcore").getAsBoolean() &&
                observed.get("cachedSettingsCurrent").getAsBoolean() &&
                observed.getAsJsonObject("dimensions").entrySet().stream().allMatch(e -> wanted.equals(e.getValue().getAsString()));
    }
}
