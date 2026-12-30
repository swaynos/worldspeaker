package org.worldspeaker.administration;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import com.mojang.serialization.JsonOps;
import net.minecraft.core.Holder;
import net.minecraft.core.registries.BuiltInRegistries;
import net.minecraft.nbt.NbtAccounter;
import net.minecraft.nbt.NbtIo;
import net.minecraft.resources.Identifier;
import net.minecraft.resources.RegistryOps;
import net.minecraft.server.MinecraftServer;
import net.minecraft.server.level.ServerPlayer;
import net.minecraft.server.players.NameAndId;
import net.minecraft.util.ProblemReporter;
import net.minecraft.world.effect.MobEffect;
import net.minecraft.world.effect.MobEffectInstance;
import net.minecraft.world.level.storage.LevelResource;
import net.minecraft.world.level.storage.TagValueInput;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.Comparator;
import java.util.Collection;
import java.util.HexFormat;
import java.util.List;
import java.util.Set;

/** Bounded persistent effects only. Never instant effects or implicit merging. */
public final class EffectAccess {
    private EffectAccess() {}
    public static boolean handles(String operation) {
        return Set.of("player.effect.apply", "player.effect.clear").contains(operation);
    }
    private static String text(JsonObject args, String key) {
        var v = args.get(key);
        if (v == null || !v.isJsonPrimitive() || !v.getAsJsonPrimitive().isString()) throw new IllegalArgumentException();
        return v.getAsString();
    }
    private static Holder.Reference<MobEffect> effect(JsonObject args) {
        String id = text(args, "effect");
        if (!id.matches("[a-z0-9_.-]+:[a-z0-9_./-]+") || id.length() > 96) throw new IllegalArgumentException();
        return BuiltInRegistries.MOB_EFFECT.get(Identifier.parse(id)).orElseThrow();
    }
    public static void validate(String operation, JsonObject args, NameAndId profile) {
        boolean apply = operation.equals("player.effect.apply");
        if (!handles(operation) || args == null || !(apply ?
                args.keySet().equals(Set.of("player", "effect", "durationSeconds", "amplifier", "hideParticles")) :
                args.keySet().equals(Set.of("player")) || args.keySet().equals(Set.of("player", "effect"))))
            throw new IllegalArgumentException();
        String player = text(args, "player");
        if (!player.equals(profile.id().toString()) && !player.equalsIgnoreCase(profile.name())) throw new IllegalArgumentException();
        if (args.has("effect")) effect(args);
        if (apply) {
            if (effect(args).value().isInstantaneous()) throw new IllegalArgumentException("instant effects unsupported");
            number(args, "durationSeconds", 1, 1200); number(args, "amplifier", 0, 4);
            if (!args.get("hideParticles").isJsonPrimitive() ||
                    !args.get("hideParticles").getAsJsonPrimitive().isBoolean()) throw new IllegalArgumentException();
        }
    }
    private static int number(JsonObject args, String key, int min, int max) {
        var v = args.get(key);
        if (v == null || !v.isJsonPrimitive() || !v.getAsJsonPrimitive().isNumber()) throw new IllegalArgumentException();
        int n = v.getAsBigDecimal().intValueExact();
        if (n < min || n > max) throw new IllegalArgumentException();
        return n;
    }
    private static List<MobEffectInstance> saved(MinecraftServer server, ServerPlayer player) throws Exception {
        var file = server.getWorldPath(LevelResource.PLAYER_DATA_DIR).resolve(player.getUUID() + ".dat");
        if (!Files.isRegularFile(file, LinkOption.NOFOLLOW_LINKS) || Files.size(file) > 1024 * 1024)
            throw new IllegalArgumentException("saved effects unavailable");
        var tag = NbtIo.readCompressed(file, NbtAccounter.create(2 * 1024 * 1024));
        if (!tag.contains("active_effects")) return List.of();
        var input = TagValueInput.create(ProblemReporter.DISCARDING, server.registryAccess(), tag);
        return input.read("active_effects", MobEffectInstance.CODEC.listOf()).orElseThrow();
    }
    private static JsonArray entries(MinecraftServer server, Collection<MobEffectInstance> effects) {
        if (effects.size() > 32) throw new IllegalArgumentException("effect capacity");
        JsonArray result = new JsonArray();
        effects.stream().sorted(Comparator.comparing(e -> BuiltInRegistries.MOB_EFFECT.getKey(e.getEffect().value()).toString()))
                .forEach(e -> {
                    var encoded = MobEffectInstance.CODEC.encodeStart(RegistryOps.create(JsonOps.INSTANCE, server.registryAccess()), e).getOrThrow();
                    if (encoded.toString().contains("\"hidden_effect\"")) throw new IllegalArgumentException("hidden effect chain unsupported");
                    JsonObject row = new JsonObject();
                    row.addProperty("effect", BuiltInRegistries.MOB_EFFECT.getKey(e.getEffect().value()).toString());
                    row.addProperty("amplifier", e.getAmplifier()); row.addProperty("durationTicks", e.getDuration());
                    row.addProperty("ambient", e.isAmbient()); row.addProperty("visible", e.isVisible()); row.addProperty("showIcon", e.showIcon());
                    result.add(row);
                });
        return result;
    }
    public static JsonArray normalized(JsonArray rows, long tick) {
        JsonArray result = new JsonArray();
        for (var entry : rows) {
            JsonObject row = entry.getAsJsonObject().deepCopy();
            int duration = row.remove("durationTicks").getAsInt();
            row.addProperty("expiryTick", duration == -1 ? -1 : tick + duration);
            result.add(row);
        }
        return result;
    }
    public static JsonObject observation(MinecraftServer server, ServerPlayer player) throws Exception {
        JsonObject result = new JsonObject();
        result.addProperty("tick", server.getTickCount());
        result.add("live", entries(server, player.getActiveEffects())); result.add("saved", entries(server, saved(server, player)));
        return result;
    }
    public static void snapshot(MinecraftServer server, ServerPlayer player, JsonObject state) throws Exception {
        var observed = observation(server, player);
        state.add("effects", normalized(observed.getAsJsonArray("live"), observed.get("tick").getAsLong()));
        state.addProperty("savedEffectsRevision", HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256")
                .digest(observed.get("saved").toString().getBytes(StandardCharsets.UTF_8))));
    }
    public static void preflight(JsonObject before, String operation, JsonObject args) {
        if (operation.equals("player.effect.apply") && before.getAsJsonArray("effects").size() >= 32)
            throw new IllegalArgumentException("effect capacity");
        if (operation.equals("player.effect.apply")) for (var row : before.getAsJsonArray("effects"))
            if (row.getAsJsonObject().get("effect").getAsString().equals(text(args, "effect")))
                throw new IllegalArgumentException("existing effect; merging unsupported");
    }
    public static void apply(ServerPlayer player, String operation, JsonObject args) {
        if (operation.equals("player.effect.apply")) {
            if (player.getActiveEffects().size() >= 32) throw new IllegalArgumentException("effect capacity");
            if (player.hasEffect(effect(args))) throw new IllegalArgumentException("existing effect");
            if (!player.addEffect(new MobEffectInstance(effect(args), number(args, "durationSeconds", 1, 1200) * 20,
                    number(args, "amplifier", 0, 4), false, !args.get("hideParticles").getAsBoolean(), true)))
                throw new IllegalArgumentException("effect refused");
        } else if (args.has("effect")) player.removeEffect(effect(args));
        else player.removeAllEffects();
    }
    public static boolean achieved(JsonObject a, JsonObject b, String operation, JsonObject args, JsonObject observation) {
        if (!observation.get("live").equals(observation.get("saved"))) return false;
        JsonArray expected = new JsonArray();
        for (var row : a.getAsJsonArray("effects"))
            if (operation.equals("player.effect.apply") || args.has("effect") &&
                    !row.getAsJsonObject().get("effect").getAsString().equals(text(args, "effect"))) expected.add(row);
        if (operation.equals("player.effect.apply")) {
            JsonObject added = new JsonObject();
            added.addProperty("effect", text(args, "effect")); added.addProperty("amplifier", args.get("amplifier").getAsInt());
            added.addProperty("ambient", false); added.addProperty("visible", !args.get("hideParticles").getAsBoolean());
            added.addProperty("showIcon", true);
            added.addProperty("expiryTick", observation.get("tick").getAsLong() + args.get("durationSeconds").getAsLong() * 20);
            expected.add(added);
        }
        var expectedList = new java.util.ArrayList<com.google.gson.JsonElement>();
        expected.forEach(expectedList::add);
        expectedList.sort(Comparator.comparing(e -> e.getAsJsonObject().get("effect").getAsString()));
        JsonArray sorted = new JsonArray(); expectedList.forEach(sorted::add);
        return sorted.equals(b.get("effects")) && a.get("inventoryRevision").equals(b.get("inventoryRevision")) &&
                a.get("gameMode").equals(b.get("gameMode"));
    }
}
