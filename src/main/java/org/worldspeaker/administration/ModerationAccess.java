package org.worldspeaker.administration;

import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import net.minecraft.network.chat.Component;
import net.minecraft.server.MinecraftServer;
import net.minecraft.server.players.NameAndId;
import net.minecraft.server.players.UserBanListEntry;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.Path;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.Date;
import java.util.HexFormat;
import java.util.Set;

/** Fixed native moderation operations, including offline cached identities. */
public final class ModerationAccess {
    private ModerationAccess() {}
    static void validate(String operation, JsonObject args, NameAndId profile) {
        if (!Set.of("player.kick", "player.ban", "player.unban", "player.operator.grant", "player.operator.revoke")
                .contains(operation) || args == null) throw new IllegalArgumentException();
        var keys = new java.util.HashSet<>(Set.of("player"));
        if (Set.of("player.kick", "player.ban").contains(operation) && args.has("reason")) keys.add("reason");
        if (!args.keySet().equals(keys)) throw new IllegalArgumentException();
        String selected = string(args, "player");
        if (!selected.equals(profile.id().toString()) && !selected.equalsIgnoreCase(profile.name()))
            throw new IllegalArgumentException();
        if (args.has("reason")) {
            String reason = string(args, "reason");
            if (reason.isEmpty() || reason.length() > 160 || reason.codePoints().anyMatch(c -> c < 32 || c == 127))
                throw new IllegalArgumentException();
        }
    }
    private record Saved(String revision, JsonObject entry) {}
    private static Saved saved(Path path, NameAndId profile) throws Exception {
        boolean exists = Files.exists(path, LinkOption.NOFOLLOW_LINKS);
        if (exists && (!Files.isRegularFile(path, LinkOption.NOFOLLOW_LINKS) || Files.size(path) > 1024 * 1024))
            throw new IllegalArgumentException("moderation list unavailable");
        byte[] bytes = exists ? Files.readAllBytes(path) : "[]".getBytes(StandardCharsets.UTF_8);
        var entries = JsonParser.parseString(new String(bytes, StandardCharsets.UTF_8)).getAsJsonArray();
        if (entries.size() > 4096) throw new IllegalArgumentException("moderation list bound");
        JsonObject matched = null;
        for (var element : entries) {
            var entry = element.getAsJsonObject();
            if (profile.id().toString().equals(string(entry, "uuid"))) {
                if (matched != null || !profile.name().equals(string(entry, "name"))) throw new IllegalArgumentException();
                matched = entry;
            }
        }
        return new Saved(HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(bytes)), matched);
    }
    static JsonObject snapshot(MinecraftServer server, NameAndId profile, JsonObject target, String epoch) throws Exception {
        if (!server.isSameThread()) throw new IllegalArgumentException();
        var list = server.getPlayerList();
        var ban = list.getBans().get(profile);
        var op = list.getOps().get(profile);
        Saved bans = saved(list.getBans().getFile().toPath(), profile);
        Saved ops = saved(list.getOps().getFile().toPath(), profile);
        var player = list.getPlayer(profile.id());
        JsonObject state = new JsonObject(), subject = new JsonObject(), result = new JsonObject();
        subject.addProperty("id", profile.id().toString()); subject.addProperty("name", profile.name());
        state.add("profile", subject); state.addProperty("serverEpoch", epoch);
        state.addProperty("session", player == null ? "" : PlayerMutationAccess.session(player));
        state.addProperty("connected", player != null && !player.isRemoved() && player.connection != null &&
                player.connection.isAcceptingMessages());
        state.addProperty("banned", ban != null && !ban.hasExpired());
        state.addProperty("banReason", ban == null ? "" : ban.getReason());
        state.addProperty("banExpires", ban == null || ban.getExpires() == null ? "" : ban.getExpires().toInstant().toString());
        state.addProperty("persistedBan", bans.entry != null);
        state.addProperty("savedBanReason", bans.entry == null ? "" : string(bans.entry, "reason"));
        state.addProperty("savedBanExpires", bans.entry == null ? "" : string(bans.entry, "expires"));
        state.addProperty("banRevision", bans.revision);
        state.addProperty("operator", list.isOp(profile));
        state.addProperty("operatorLevel", op == null ? -1 : op.permissions().level().id());
        state.addProperty("operatorBypass", op != null && op.getBypassesPlayerLimit());
        state.addProperty("persistedOperator", ops.entry != null);
        state.addProperty("savedOperatorLevel", ops.entry == null ? -1 : ops.entry.get("level").getAsInt());
        state.addProperty("savedOperatorBypass", ops.entry != null && ops.entry.get("bypassesPlayerLimit").getAsBoolean());
        state.addProperty("opRevision", ops.revision);
        state.addProperty("defaultOperatorLevel", server.operatorUserPermissions().level().id());
        result.add("target", target.deepCopy()); result.add("state", state);
        return result;
    }
    static void preflight(JsonObject before, String operation) {
        if (operation.equals("player.kick") && !before.getAsJsonObject("state").get("connected").getAsBoolean())
            throw new IllegalArgumentException("kick requires a current connected session");
    }
    static boolean disconnecting(String operation, JsonObject before) {
        return Set.of("player.kick", "player.ban").contains(operation) &&
                before.getAsJsonObject("state").get("connected").getAsBoolean();
    }
    static void apply(MinecraftServer server, NameAndId profile, String operation, JsonObject args) throws Exception {
        var list = server.getPlayerList();
        switch (operation) {
            case "player.ban" -> {
                list.getBans().add(new UserBanListEntry(profile, new Date(), "Worldspeaker administration", null, reason(args)));
                list.getBans().save();
            }
            case "player.unban" -> { list.getBans().remove(profile); list.getBans().save(); }
            case "player.operator.grant" -> { list.op(profile); list.getOps().save(); }
            case "player.operator.revoke" -> { list.deop(profile); list.getOps().save(); }
            case "player.kick" -> {}
            default -> throw new IllegalArgumentException();
        }
        if (Set.of("player.kick", "player.ban").contains(operation)) {
            var player = list.getPlayer(profile.id());
            if (player != null && player.connection != null && player.connection.isAcceptingMessages())
                player.connection.disconnect(Component.literal(reason(args)));
        }
    }
    /** Persistent acceptance only; asynchronous network disconnects need a later independent observation. */
    static boolean accepted(JsonObject before, JsonObject after, String operation, JsonObject args) {
        JsonObject a = before.getAsJsonObject("state"), b = after.getAsJsonObject("state");
        boolean banUnchanged = a.get("banRevision").equals(b.get("banRevision"));
        boolean opsUnchanged = a.get("opRevision").equals(b.get("opRevision"));
        return switch (operation) {
            case "player.ban" -> opsUnchanged && b.get("banned").getAsBoolean() && b.get("persistedBan").getAsBoolean() &&
                    string(b, "banReason").equals(reason(args)) && string(b, "savedBanReason").equals(reason(args)) &&
                    string(b, "banExpires").isEmpty() && string(b, "savedBanExpires").equals("forever");
            case "player.unban" -> opsUnchanged && !b.get("banned").getAsBoolean() && !b.get("persistedBan").getAsBoolean();
            case "player.operator.grant" -> banUnchanged && b.get("operator").getAsBoolean() &&
                    b.get("persistedOperator").getAsBoolean() &&
                    b.get("operatorLevel").equals(a.get("defaultOperatorLevel")) &&
                    b.get("operatorLevel").equals(b.get("savedOperatorLevel")) &&
                    b.get("operatorBypass").equals(b.get("savedOperatorBypass"));
            case "player.operator.revoke" -> banUnchanged && !b.get("operator").getAsBoolean() &&
                    !b.get("persistedOperator").getAsBoolean();
            case "player.kick" -> banUnchanged && opsUnchanged;
            default -> false;
        };
    }
    private static String reason(JsonObject args) { return args.has("reason") ? string(args, "reason") : "Removed by server administration"; }
    private static String string(JsonObject object, String key) {
        var value = object.get(key);
        if (value == null || !value.isJsonPrimitive() || !value.getAsJsonPrimitive().isString()) throw new IllegalArgumentException();
        return value.getAsString();
    }
}
