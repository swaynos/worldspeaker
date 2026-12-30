package org.worldspeaker.administration;

import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonPrimitive;
import com.mojang.brigadier.StringReader;
import net.minecraft.nbt.NbtAccounter;
import net.minecraft.nbt.NbtIo;
import net.minecraft.nbt.NbtOps;
import net.minecraft.resources.Identifier;
import net.minecraft.server.MinecraftServer;
import net.minecraft.world.level.gamerules.GameRule;
import net.minecraft.world.level.gamerules.GameRuleMap;
import org.worldspeaker.administration.mixin.SavedDataPathInvoker;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.util.Set;

/** Registered, server-scoped gamerules; never interprets a console command. */
public final class GameruleAccess {
    private GameruleAccess() {}
    static void validate(JsonObject args) {
        if (args == null || !args.keySet().equals(Set.of("rule", "value"))) throw new IllegalArgumentException();
        JsonElement name = args.get("rule"), value = args.get("value");
        if (!name.isJsonPrimitive() || !name.getAsJsonPrimitive().isString() ||
                !name.getAsString().matches("[a-z][a-z0-9_.:-]{0,95}") || !value.isJsonPrimitive())
            throw new IllegalArgumentException();
        var primitive = value.getAsJsonPrimitive();
        if (!primitive.isBoolean()) {
            if (!primitive.isNumber()) throw new IllegalArgumentException();
            primitive.getAsBigDecimal().intValueExact();
        }
    }
    private static GameRule<?> resolve(MinecraftServer server, JsonObject args) {
        validate(args);
        if (!server.isSameThread()) throw new IllegalArgumentException();
        Identifier id = Identifier.parse(args.get("rule").getAsString());
        GameRule<?> rule = server.getGameRules().availableRules().filter(r -> r.getIdentifier().equals(id))
                .findFirst().orElseThrow();
        value(rule, args);
        return rule;
    }
    private static <T> T value(GameRule<T> rule, JsonObject args) {
        var value = args.getAsJsonPrimitive("value");
        if (rule.valueClass() == Boolean.class ? !value.isBoolean() :
                rule.valueClass() != Integer.class || !value.isNumber()) throw new IllegalArgumentException();
        String text = value.isBoolean() ? Boolean.toString(value.getAsBoolean()) :
                Integer.toString(value.getAsBigDecimal().intValueExact());
        try {
            StringReader reader = new StringReader(text);
            T parsed = rule.argument().parse(reader);
            if (reader.canRead()) throw new IllegalArgumentException();
            // Both command argument constraints and persisted codec must agree.
            if (!parsed.equals(rule.deserialize(text).getOrThrow())) throw new IllegalArgumentException();
            return parsed;
        } catch (Exception invalid) { throw new IllegalArgumentException("invalid registered gamerule value"); }
    }
    private static JsonPrimitive json(Object value) {
        if (value instanceof Boolean booleanValue) return new JsonPrimitive(booleanValue);
        if (value instanceof Integer integerValue) return new JsonPrimitive(integerValue);
        throw new IllegalArgumentException();
    }
    private static long revision(MinecraftServer server) {
        long revision = ((MutationRevisionAccess) server.getGameRules()).worldspeakerAdministration$revision();
        if (revision == Long.MAX_VALUE) throw new IllegalArgumentException("revision exhausted");
        return revision;
    }
    static JsonObject snapshot(MinecraftServer server, JsonObject args, JsonObject target, String epoch) throws Exception {
        GameRule<?> rule = resolve(server, args);
        JsonObject state = observation(server, args);
        state.addProperty("serverEpoch", epoch);
        JsonObject result = new JsonObject();
        result.add("target", target.deepCopy());
        result.add("state", state);
        return result;
    }
    static JsonObject observation(MinecraftServer server, JsonObject args) throws Exception {
        GameRule<?> rule = resolve(server, args);
        JsonObject result = new JsonObject();
        result.addProperty("scope", "server");
        result.addProperty("rule", rule.getIdentifier().toString());
        result.addProperty("type", rule.valueClass() == Boolean.class ? "boolean" : "integer");
        result.addProperty("revision", revision(server));
        result.add("value", json(server.getGameRules().get(rule)));
        var path = ((SavedDataPathInvoker) (Object) server.getDataStorage())
                .worldspeakerAdministration$dataFile(GameRuleMap.TYPE.id());
        boolean exists = Files.exists(path, LinkOption.NOFOLLOW_LINKS);
        result.addProperty("persisted", exists);
        if (exists) {
            if (!Files.isRegularFile(path, LinkOption.NOFOLLOW_LINKS) || Files.size(path) > 1024 * 1024)
                throw new IllegalArgumentException("saved gamerules unavailable");
            var root = NbtIo.readCompressed(path, NbtAccounter.create(2 * 1024 * 1024));
            var saved = GameRuleMap.CODEC.parse(server.registryAccess().createSerializationContext(NbtOps.INSTANCE),
                    root.getCompoundOrEmpty("data")).getOrThrow();
            if (!saved.has(rule)) throw new IllegalArgumentException("saved gamerule missing");
            result.add("savedValue", json(saved.get(rule)));
        }
        return result;
    }
    private static <T> void set(MinecraftServer server, GameRule<T> rule, JsonObject args) {
        server.getGameRules().set(rule, value(rule, args), server);
    }
    static void apply(MinecraftServer server, JsonObject args) {
        set(server, resolve(server, args), args);
        server.getDataStorage().saveAndJoin();
    }
    static boolean achieved(JsonObject args, JsonObject observation) {
        return observation.get("persisted").getAsBoolean() &&
                args.get("value").equals(observation.get("value")) &&
                args.get("value").equals(observation.get("savedValue"));
    }
}
