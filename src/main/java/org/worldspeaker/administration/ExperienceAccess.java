package org.worldspeaker.administration;

import com.google.gson.JsonObject;
import net.minecraft.nbt.CompoundTag;
import net.minecraft.server.level.ServerPlayer;
import net.minecraft.server.players.NameAndId;
import java.util.Set;

/** Bounded vanilla XP only; set points means progress within the current level. */
public final class ExperienceAccess {
    private ExperienceAccess() {}
    public static boolean handles(String operation) {
        return Set.of("player.experience.add", "player.experience.set").contains(operation);
    }
    public static void validate(String operation, JsonObject args, NameAndId profile) {
        if (!handles(operation) || args == null || !args.keySet().equals(Set.of("player", "amount", "unit")) ||
                !args.get("player").isJsonPrimitive() || !args.get("player").getAsJsonPrimitive().isString())
            throw new IllegalArgumentException();
        String player = args.get("player").getAsString();
        if (!player.equals(profile.id().toString()) && !player.equalsIgnoreCase(profile.name()))
            throw new IllegalArgumentException();
        amount(operation, args);
    }
    private static int amount(String operation, JsonObject args) {
        if (!args.get("unit").isJsonPrimitive() || !args.get("unit").getAsJsonPrimitive().isString() ||
                !Set.of("points", "levels").contains(args.get("unit").getAsString()) ||
                !args.get("amount").isJsonPrimitive() || !args.get("amount").getAsJsonPrimitive().isNumber())
            throw new IllegalArgumentException();
        int amount = args.get("amount").getAsBigDecimal().intValueExact();
        int max = args.get("unit").getAsString().equals("points") ? 100000 :
                operation.endsWith(".add") ? 1000 : 10000;
        if (amount < 0 || amount > max) throw new IllegalArgumentException("unqualified XP amount");
        return amount;
    }
    private static int needed(int level) {
        return level >= 30 ? 112 + (level - 30) * 9 : level >= 15 ? 37 + (level - 15) * 5 : 7 + level * 2;
    }
    private static JsonObject value(int level, int total, float progress) {
        if (level < 0 || level > 10000 || total < 0 || !Float.isFinite(progress) || progress < 0 || progress >= 1)
            throw new IllegalArgumentException("unqualified XP baseline");
        JsonObject value = new JsonObject();
        value.addProperty("level", level); value.addProperty("total", total);
        value.addProperty("progressBits", Float.floatToIntBits(progress));
        return value;
    }
    public static JsonObject current(ServerPlayer player) {
        return value(player.experienceLevel, player.totalExperience, player.experienceProgress);
    }
    public static JsonObject saved(CompoundTag tag) {
        // Decode without imposing XP-operation bounds on unrelated player reads.
        JsonObject saved = new JsonObject();
        saved.addProperty("level", tag.getIntOr("XpLevel", -1));
        saved.addProperty("total", tag.getIntOr("XpTotal", -1));
        saved.addProperty("progressBits", Float.floatToIntBits(tag.getFloatOr("XpP", -1)));
        return saved;
    }
    public static JsonObject plan(JsonObject before, String operation, JsonObject args) {
        int level = before.get("level").getAsInt(), total = before.get("total").getAsInt();
        float progress = Float.intBitsToFloat(before.get("progressBits").getAsInt());
        value(level, total, progress);
        int amount = amount(operation, args);
        if (args.get("unit").getAsString().equals("levels"))
            level = operation.endsWith(".add") ? level + amount : amount;
        else if (operation.endsWith(".set")) {
            if (amount >= needed(level)) throw new IllegalArgumentException("points exceed current level");
            progress = (float) amount / needed(level);
        } else {
            if ((long) total + amount > Integer.MAX_VALUE) throw new IllegalArgumentException("XP overflow");
            total += amount;
            progress += (float) amount / needed(level);
            for (int steps = 0; progress >= 1; steps++) {
                if (steps >= 1000 || level >= 10000) throw new IllegalArgumentException("XP work bound");
                progress = (progress - 1) * needed(level);
                level++; progress /= needed(level);
            }
        }
        return value(level, total, progress);
    }
    public static void apply(ServerPlayer player, String operation, JsonObject args) {
        plan(current(player), operation, args); // Refuse overflow/clamping before effects.
        int amount = amount(operation, args);
        if (args.get("unit").getAsString().equals("levels")) {
            if (operation.endsWith(".add")) player.giveExperienceLevels(amount);
            else player.setExperienceLevels(amount);
        } else {
            if (operation.endsWith(".add")) player.giveExperiencePoints(amount);
            else player.setExperiencePoints(amount);
        }
    }
}
