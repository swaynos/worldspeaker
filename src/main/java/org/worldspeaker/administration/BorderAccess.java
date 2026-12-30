package org.worldspeaker.administration;

import com.google.gson.JsonObject;
import net.minecraft.core.registries.Registries;
import net.minecraft.nbt.NbtAccounter;
import net.minecraft.nbt.NbtIo;
import net.minecraft.nbt.NbtOps;
import net.minecraft.resources.Identifier;
import net.minecraft.resources.ResourceKey;
import net.minecraft.server.MinecraftServer;
import net.minecraft.server.level.ServerLevel;
import net.minecraft.world.level.border.WorldBorder;
import org.worldspeaker.administration.mixin.SavedDataPathInvoker;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.util.Set;

/** Dimension-owned border size only. Never centers, damage, warning or infrastructure parameters. */
public final class BorderAccess {
    private BorderAccess() {}
    static void validate(JsonObject args) {
        if (args == null || !args.keySet().equals(Set.of("dimension","diameter","transitionSeconds")) ||
                !args.get("dimension").isJsonPrimitive() || !args.get("dimension").getAsJsonPrimitive().isString())
            throw new IllegalArgumentException();
        String id = args.get("dimension").getAsString();
        if (id.length() > 96 || !id.matches("[a-z0-9_.-]+:[a-z0-9_./-]+") ||
                !args.get("diameter").isJsonPrimitive() || !args.get("diameter").getAsJsonPrimitive().isNumber() ||
                !args.get("transitionSeconds").isJsonPrimitive() || !args.get("transitionSeconds").getAsJsonPrimitive().isNumber())
            throw new IllegalArgumentException();
        double diameter = args.get("diameter").getAsDouble();
        int seconds = args.get("transitionSeconds").getAsBigDecimal().intValueExact();
        if (!Double.isFinite(diameter) || diameter < 1 || diameter > 59999968 || seconds < 0 || seconds > 300)
            throw new IllegalArgumentException("border request outside qualified bounds");
    }
    private static ServerLevel level(MinecraftServer server, JsonObject args) {
        validate(args);
        if (!server.isSameThread()) throw new IllegalArgumentException();
        var level = server.getLevel(ResourceKey.create(Registries.DIMENSION,Identifier.parse(args.get("dimension").getAsString())));
        if (level == null) throw new IllegalArgumentException("dimension unavailable");
        return level;
    }
    private static JsonObject settings(WorldBorder.Settings value) {
        JsonObject result = new JsonObject();
        result.addProperty("centerX",value.centerX()); result.addProperty("centerZ",value.centerZ());
        result.addProperty("damagePerBlock",value.damagePerBlock()); result.addProperty("safeZone",value.safeZone());
        result.addProperty("warningBlocks",value.warningBlocks()); result.addProperty("warningTime",value.warningTime());
        result.addProperty("size",value.size()); result.addProperty("remainingTicks",value.lerpTime());
        result.addProperty("target",value.lerpTarget()); return result;
    }
    private static JsonObject saved(ServerLevel level) throws Exception {
        var file = ((SavedDataPathInvoker) level.getDataStorage()).worldspeakerAdministration$dataFile(WorldBorder.TYPE.id());
        if (!Files.isRegularFile(file,LinkOption.NOFOLLOW_LINKS) || Files.size(file) > 1024 * 1024)
            throw new IllegalArgumentException("saved border unavailable");
        var data = NbtIo.readCompressed(file,NbtAccounter.create(2 * 1024 * 1024)).getCompoundOrEmpty("data");
        return settings(WorldBorder.Settings.CODEC.parse(NbtOps.INSTANCE,data).getOrThrow());
    }
    static JsonObject observation(MinecraftServer server, JsonObject args) throws Exception {
        var level = level(server,args); var border = level.getWorldBorder();
        long revision = ((MutationRevisionAccess) border).worldspeakerAdministration$revision();
        if (revision == Long.MAX_VALUE) throw new IllegalArgumentException("border revision exhausted");
        JsonObject result = new JsonObject();
        result.addProperty("scope","dimension"); result.addProperty("dimension",args.get("dimension").getAsString());
        result.addProperty("revision",revision); result.addProperty("absoluteMaxSize",border.getAbsoluteMaxSize());
        result.add("live",settings(new WorldBorder.Settings(border))); result.add("saved",saved(level));
        JsonObject others = new JsonObject();
        for (var other : server.getAllLevels()) if (other != level) {
            var otherBorder = other.getWorldBorder();
            if (otherBorder == border) throw new IllegalArgumentException("shared border ownership unsupported");
            long otherRevision = ((MutationRevisionAccess) otherBorder).worldspeakerAdministration$revision();
            if (otherRevision == Long.MAX_VALUE) throw new IllegalArgumentException("border revision exhausted");
            others.addProperty(other.dimension().identifier().toString(),otherRevision);
        }
        result.add("otherRevisions",others); result.addProperty("gameTime",level.getGameTime()); return result;
    }
    static JsonObject snapshot(MinecraftServer server, JsonObject args, JsonObject target, String epoch) throws Exception {
        var state = observation(server,args); state.remove("gameTime"); state.addProperty("serverEpoch",epoch);
        JsonObject result = new JsonObject(); result.add("target",target.deepCopy()); result.add("state",state); return result;
    }
    static void preflight(JsonObject state, JsonObject args) {
        var live = state.getAsJsonObject("live");
        if (live.get("remainingTicks").getAsLong() != 0 || !live.equals(state.get("saved")))
            throw new IllegalArgumentException("active or unsaved border; transition replacement unsupported");
        double radius = args.get("diameter").getAsDouble() / 2, max = state.get("absoluteMaxSize").getAsDouble();
        if (Math.abs(live.get("centerX").getAsDouble()) + radius > max ||
                Math.abs(live.get("centerZ").getAsDouble()) + radius > max)
            throw new IllegalArgumentException("requested border would be clipped");
    }
    static void apply(MinecraftServer server, JsonObject args) throws Exception {
        var before = observation(server,args); preflight(before,args);
        var level = level(server,args); var border = level.getWorldBorder();
        double wanted = args.get("diameter").getAsDouble(), from = border.getSize();
        long ticks = args.get("transitionSeconds").getAsLong() * 20;
        if (ticks == 0 || from == wanted) border.setSize(wanted);
        else border.lerpSizeBetween(from,wanted,ticks,level.getGameTime());
        level.getDataStorage().saveAndJoin();
        var after = observation(server,args);
        if (!before.get("otherRevisions").equals(after.get("otherRevisions")))
            throw new IllegalArgumentException("another border changed");
        for (String key : Set.of("centerX","centerZ","damagePerBlock","safeZone","warningBlocks","warningTime"))
            if (!before.getAsJsonObject("live").get(key).equals(after.getAsJsonObject("live").get(key)))
                throw new IllegalArgumentException("unrequested border metadata changed");
    }
    static boolean achieved(JsonObject args, JsonObject observed) {
        var live = observed.getAsJsonObject("live"); var saved = observed.getAsJsonObject("saved");
        if (!live.equals(saved) || live.get("target").getAsDouble() != args.get("diameter").getAsDouble()) return false;
        long remaining = live.get("remainingTicks").getAsLong();
        return remaining == 0 ? live.get("size").getAsDouble() == args.get("diameter").getAsDouble() :
                remaining == args.get("transitionSeconds").getAsLong() * 20;
    }
}
