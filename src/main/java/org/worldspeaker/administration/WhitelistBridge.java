package org.worldspeaker.administration;

import com.google.gson.JsonElement;
import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import com.google.gson.JsonPrimitive;
import com.google.gson.Strictness;
import com.google.gson.stream.JsonReader;
import com.google.gson.stream.JsonToken;
import com.mojang.brigadier.arguments.StringArgumentType;
import net.fabricmc.api.ModInitializer;
import net.fabricmc.fabric.api.command.v2.CommandRegistrationCallback;
import net.fabricmc.fabric.api.event.lifecycle.v1.ServerLifecycleEvents;
import net.minecraft.commands.CommandSourceStack;
import net.minecraft.commands.Commands;
import net.minecraft.network.chat.Component;
import net.minecraft.server.players.NameAndId;
import net.minecraft.server.players.UserWhiteListEntry;
import net.minecraft.server.rcon.RconConsoleSource;
import net.minecraft.world.level.storage.LevelResource;
import org.worldspeaker.administration.mixin.WhitelistBridgeSourceAccessor;

import java.io.IOException;
import java.io.StringReader;
import java.nio.ByteBuffer;
import java.nio.channels.FileChannel;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.nio.file.StandardOpenOption;
import java.nio.file.attribute.PosixFilePermissions;
import java.security.MessageDigest;
import java.util.Base64;
import java.util.HexFormat;
import java.util.Set;
import java.util.UUID;

/**
 * Separately packaged, default-off whitelist compare-and-apply bridge.
 * Only authenticated operator transports may reach it; no player command source.
 * No Discord identity, model output, path or console command is trusted here.
 */
public final class WhitelistBridge implements ModInitializer {
    private static final String EPOCH = UUID.randomUUID().toString();
    private static final Base64.Encoder ENCODE = Base64.getUrlEncoder().withoutPadding();
    private UUID worldId;
    private Path ledger;

    @Override
    public void onInitialize() {
        if (!"true".equals(System.getProperty("worldspeaker.administration.enabled"))) return;
        worldId = canonicalUuid(System.getProperty("worldspeaker.administration.world"));
        ledger = Path.of(System.getProperty("worldspeaker.administration.state")).toAbsolutePath().normalize();
        try {
            requirePrivateDirectory(ledger);
        } catch (IOException invalid) {
            throw new IllegalStateException("Private administration state unavailable");
        }
        ServerLifecycleEvents.SERVER_STARTED.register(server -> {
            try {
                Path world = server.getWorldPath(LevelResource.ROOT).toRealPath();
                if (ledger.startsWith(world)) throw new IOException("ledger must not be restored with world data");
                Path marker = world.resolve("worldspeaker-administration-world.id");
                if (!Files.exists(marker, LinkOption.NOFOLLOW_LINKS)) {
                    try (FileChannel channel = FileChannel.open(marker,
                            Set.of(StandardOpenOption.CREATE_NEW, StandardOpenOption.WRITE),
                            PosixFilePermissions.asFileAttribute(PosixFilePermissions.fromString("rw-------")))) {
                        channel.write(StandardCharsets.UTF_8.encode(worldId.toString()));
                        channel.force(true);
                    }
                    syncDirectory(world);
                }
                requirePrivateFile(marker);
                if (!worldId.toString().equals(Files.readString(marker))) throw new IOException("wrong world identity");
            } catch (IOException invalid) {
                throw new IllegalStateException("Administration world identity unavailable");
            }
        });
        CommandRegistrationCallback.EVENT.register((dispatcher, access, environment) ->
                dispatcher.register(Commands.literal("wswhitelist").requires(WhitelistBridge::allowed)
                        .then(Commands.literal("inspect").then(Commands.argument("payload", StringArgumentType.word())
                                .executes(c -> handle(c.getSource(), "inspect", StringArgumentType.getString(c, "payload")))))
                        .then(Commands.literal("apply").then(Commands.argument("payload", StringArgumentType.word())
                                .executes(c -> handle(c.getSource(), "apply", StringArgumentType.getString(c, "payload")))))));
        CommandRegistrationCallback.EVENT.register((dispatcher, access, environment) ->
                dispatcher.register(Commands.literal("wsplayer").requires(WhitelistBridge::allowed)
                        .then(Commands.literal("inspect").then(Commands.argument("payload", StringArgumentType.word())
                                .executes(c -> handle(c.getSource(), "player.inspect", StringArgumentType.getString(c, "payload")))))
                        .then(Commands.literal("apply").then(Commands.argument("payload", StringArgumentType.word())
                                .executes(c -> handle(c.getSource(), "player.apply", StringArgumentType.getString(c, "payload")))))));
        CommandRegistrationCallback.EVENT.register((dispatcher, access, environment) ->
                dispatcher.register(Commands.literal("wsworld").requires(WhitelistBridge::allowed)
                        .then(Commands.literal("inspect").then(Commands.argument("payload", StringArgumentType.word())
                                .executes(c -> handle(c.getSource(), "world.inspect", StringArgumentType.getString(c, "payload")))))
                        .then(Commands.literal("apply").then(Commands.argument("payload", StringArgumentType.word())
                                .executes(c -> handle(c.getSource(), "world.apply", StringArgumentType.getString(c, "payload")))))));
        CommandRegistrationCallback.EVENT.register((dispatcher, access, environment) ->
                dispatcher.register(Commands.literal("wsmoderation").requires(WhitelistBridge::allowed)
                        .then(Commands.literal("inspect").then(Commands.argument("payload", StringArgumentType.word())
                                .executes(c -> handle(c.getSource(), "moderation.inspect", StringArgumentType.getString(c, "payload")))))
                        .then(Commands.literal("apply").then(Commands.argument("payload", StringArgumentType.word())
                                .executes(c -> handle(c.getSource(), "moderation.apply", StringArgumentType.getString(c, "payload")))))));
    }

    private static boolean allowed(CommandSourceStack source) {
        if (source.getEntity() != null || !((Object) source instanceof WhitelistBridgeSourceAccessor accessor)) return false;
        var output = accessor.worldspeakerAdministration$source();
        return output == source.getServer() || output instanceof RconConsoleSource;
    }

    private int handle(CommandSourceStack source, String action, String token) {
        long receivedMillis = System.currentTimeMillis(), receivedNanos = System.nanoTime();
        JsonObject result = new JsonObject();
        result.addProperty("version", 1);
        result.addProperty("status", "rejected");
        try {
            if (!allowed(source) || !source.getServer().isSameThread() || token.length() > 8192 ||
                    !token.matches("[A-Za-z0-9_-]+")) throw new IllegalArgumentException();
            String encoded = token.startsWith("z_") ? token.substring(2) : token;
            byte[] bytes = Base64.getUrlDecoder().decode(encoded);
            if (!ENCODE.encodeToString(bytes).equals(encoded)) throw new IllegalArgumentException();
            if (token.startsWith("z_")) {
                java.util.zip.Inflater inflater = new java.util.zip.Inflater(true);
                var compressed = new java.io.ByteArrayInputStream(bytes);
                try (var input = new java.util.zip.InflaterInputStream(compressed, inflater)) {
                    bytes = input.readNBytes(4097);
                    if (!inflater.finished() || inflater.getRemaining() != 0 || compressed.available() != 0)
                        throw new IllegalArgumentException();
                } finally { inflater.end(); }
            }
            if (bytes.length > 4096) throw new IllegalArgumentException();
            JsonObject request = strictObject(new String(bytes, StandardCharsets.UTF_8));
            boolean playerMutation = action.startsWith("player.");
            boolean worldMutation = action.startsWith("world.");
            boolean moderationMutation = action.startsWith("moderation.");
            boolean inspecting = action.endsWith("inspect");
            var keys = new java.util.HashSet<>(Set.of("version", "nonce", "target"));
            if (!worldMutation) keys.add("profile");
            if (playerMutation || worldMutation || moderationMutation) keys.addAll(Set.of("operation", "arguments"));
            if (!inspecting) keys.addAll(Set.of("operation", "operationId", "expected", "admissionDeadline"));
            exact(request, keys);
            if (!request.get("version").toString().equals("1")) throw new IllegalArgumentException();
            String nonce = string(request, "nonce");
            if (!nonce.matches("[0-9a-f]{32}")) throw new IllegalArgumentException();
            result.addProperty("nonce", nonce);
            JsonObject target = request.getAsJsonObject("target");
            exact(target, Set.of("server", "worldId"));
            if (!"VoiceSurvival".equals(string(target, "server")) ||
                    !worldId.equals(canonicalUuid(string(target, "worldId")))) throw new IllegalArgumentException();
            NameAndId profile = null;
            if (!worldMutation) {
                JsonObject profileJson = request.getAsJsonObject("profile");
                exact(profileJson, Set.of("id", "name"));
                profile = new NameAndId(canonicalUuid(string(profileJson, "id")), string(profileJson, "name"));
                if (!profile.name().matches("[A-Za-z0-9_]{1,16}")) throw new IllegalArgumentException();
                // UUID cache lookup only: never perform a network profile lookup on the game thread.
                NameAndId known = source.getServer().services().nameToIdCache().get(profile.id()).orElseThrow();
                if (!known.equals(profile)) throw new IllegalArgumentException();
            }
            String operation = playerMutation || worldMutation || moderationMutation || !inspecting ? string(request, "operation") : "whitelist.inspect";
            JsonObject arguments = playerMutation || worldMutation || moderationMutation ? request.getAsJsonObject("arguments") : null;
            if (playerMutation) PlayerMutationAccess.validate(operation, arguments, profile);
            if (worldMutation) WorldMutationAccess.validate(operation, arguments);
            if (moderationMutation) ModerationAccess.validate(operation, arguments, profile);
            JsonObject before = moderationMutation ? ModerationAccess.snapshot(source.getServer(), profile, target, EPOCH) :
                    worldMutation ? WorldMutationAccess.snapshot(source.getServer(), operation, arguments, target, EPOCH) :
                    playerMutation ? PlayerMutationAccess.snapshot(source.getServer(), profile, operation, arguments, target, EPOCH) :
                    snapshot(source, profile);
            if (inspecting) {
                result.addProperty("status", "observed");
                result.add("snapshot", before);
                if (playerMutation) result.add("observation", PlayerMutationAccess.observation(source.getServer(), profile, operation));
                if (worldMutation) result.add("observation", WorldMutationAccess.observation(source.getServer(), operation, arguments));
            } else {
                if (!playerMutation && !worldMutation && !moderationMutation && !Set.of("whitelist.add", "whitelist.remove").contains(operation)) throw new IllegalArgumentException();
                String id = string(request, "operationId");
                if (!id.matches("[0-9a-f]{64}")) throw new IllegalArgumentException();
                result.addProperty("operationId", id);
                // The transport nonce changes on retry, but the operation identity does not.
                JsonObject immutable = request.deepCopy();
                immutable.remove("nonce");
                // Admission may be renewed, but an operation never may be.
                immutable.remove("admissionDeadline");
                String requestDigest = sha(immutable.toString().getBytes(StandardCharsets.UTF_8));
                Path entry = ledger.resolve(id + ".json");
                if (Files.exists(entry, LinkOption.NOFOLLOW_LINKS)) {
                    requirePrivateFile(entry);
                    JsonObject previous = strictObject(Files.readString(entry));
                    if (!requestDigest.equals(string(previous, "requestDigest"))) throw new IllegalArgumentException();
                    result.addProperty("status", "verified".equals(string(previous, "state")) ? "recorded" :
                            "submitted".equals(string(previous, "state")) ? "submitted" : "unknown");
                    result.add("snapshot", before);
                    if (previous.has("observation")) result.add("observation", previous.get("observation").deepCopy());
                } else {
                    requireAdmissionDeadline(request, receivedMillis, receivedNanos);
                    if (!before.equals(request.getAsJsonObject("expected"))) {
                        result.addProperty("reason", "preconditions_changed");
                        result.add("snapshot", before);
                        throw new IllegalArgumentException();
                    }
                    if (playerMutation) PlayerMutationAccess.preflight(before, operation, arguments);
                    if (worldMutation) WorldMutationAccess.preflight(source.getServer(), operation, before, arguments);
                    if (moderationMutation) ModerationAccess.preflight(before, operation);
                    JsonObject record = new JsonObject();
                    record.addProperty("requestDigest", requestDigest);
                    record.addProperty("state", "executing");
                    writeNew(entry, record);
                    // Nothing may yield between the compare, durable admission and mutation.
                    try {
                        requireAdmissionDeadline(request, receivedMillis, receivedNanos);
                        JsonObject after;
                        JsonObject observation = new JsonObject();
                        if (moderationMutation) {
                            ModerationAccess.apply(source.getServer(), profile, operation, arguments);
                            after = ModerationAccess.snapshot(source.getServer(), profile, target, EPOCH);
                            observation = after.getAsJsonObject("state").deepCopy();
                            if (!ModerationAccess.accepted(before, after, operation, arguments)) throw new IOException("unverified");
                        } else if (worldMutation) {
                            WorldMutationAccess.apply(source.getServer(), operation, arguments);
                            after = WorldMutationAccess.snapshot(source.getServer(), operation, arguments, target, EPOCH);
                            observation = WorldMutationAccess.observation(source.getServer(), operation, arguments);
                            if (!WorldMutationAccess.achieved(operation, arguments, observation)) throw new IOException("unverified");
                        } else if (playerMutation) {
                            PlayerMutationAccess.apply(source.getServer(), profile, operation, arguments);
                            after = PlayerMutationAccess.snapshot(source.getServer(), profile, operation, arguments, target, EPOCH);
                            observation = PlayerMutationAccess.observation(source.getServer(), profile, operation);
                            if (!PlayerMutationAccess.achieved(before, after, operation, arguments, observation)) throw new IOException("unverified");
                        } else {
                            var list = source.getServer().getPlayerList().getWhiteList();
                            boolean wanted = operation.equals("whitelist.add");
                            if (wanted) list.add(new UserWhiteListEntry(profile));
                            else list.remove(profile);
                            list.save();
                            after = snapshot(source, profile);
                            boolean runtime = after.getAsJsonObject("state").get("listed").getAsBoolean();
                            boolean persisted = after.getAsJsonObject("state").get("persisted").getAsBoolean();
                            if (runtime != wanted || persisted != wanted) throw new IOException("unverified");
                        }
                        String finalState = moderationMutation && ModerationAccess.disconnecting(operation, before) ? "submitted" : "verified";
                        record.addProperty("state", finalState);
                        record.add("observation", observation.deepCopy());
                        replace(entry, record);
                        result.addProperty("status", finalState);
                        result.add("snapshot", after);
                        result.add("observation", observation);
                    } catch (Exception interrupted) {
                        if (Boolean.getBoolean("worldspeaker.fixture.players")) interrupted.printStackTrace();
                        // Retain the executing record; never repeat an uncertain effect.
                        result.addProperty("status", "unknown");
                    }
                }
            }
        } catch (Exception denied) {
            result.addProperty("status", "rejected");
        }
        String response = "WSADMIN1:" + ENCODE.encodeToString(result.toString().getBytes(StandardCharsets.UTF_8));
        source.sendSuccess(() -> Component.literal(response), false);
        return "rejected".equals(result.get("status").getAsString()) ? 0 : 1;
    }

    private static void requireAdmissionDeadline(JsonObject request, long receivedMillis, long receivedNanos) {
        var value = request.get("admissionDeadline");
        if (value == null || !value.isJsonPrimitive() || !value.getAsJsonPrimitive().isNumber())
            throw new IllegalArgumentException();
        long deadline = value.getAsBigDecimal().longValueExact(), now = System.currentTimeMillis();
        if (deadline <= now || deadline > receivedMillis + 2000 || now < receivedMillis ||
                System.nanoTime() - receivedNanos >= (deadline - receivedMillis) * 1000000L)
            throw new IllegalArgumentException("admission expired");
    }

    private JsonObject snapshot(CommandSourceStack source, NameAndId profile) throws Exception {
        var list = source.getServer().getPlayerList().getWhiteList();
        Path file = list.getFile().toPath();
        if (Files.exists(file, LinkOption.NOFOLLOW_LINKS) &&
                (!Files.isRegularFile(file, LinkOption.NOFOLLOW_LINKS) || Files.size(file) > 1024 * 1024))
            throw new IOException("whitelist unavailable");
        byte[] bytes = Files.exists(file, LinkOption.NOFOLLOW_LINKS) ? Files.readAllBytes(file) : "[]".getBytes(StandardCharsets.UTF_8);
        boolean persisted = false;
        int matches = 0;
        for (JsonElement element : JsonParser.parseString(new String(bytes, StandardCharsets.UTF_8)).getAsJsonArray()) {
            JsonObject entry = element.getAsJsonObject();
            if (profile.id().toString().equals(string(entry, "uuid"))) {
                if (!profile.name().equals(string(entry, "name")) || ++matches > 1) throw new IOException("ambiguous profile");
                persisted = true;
            }
        }
        JsonObject target = new JsonObject();
        target.addProperty("server", "VoiceSurvival");
        target.addProperty("worldId", worldId.toString());
        JsonObject subject = new JsonObject();
        subject.addProperty("id", profile.id().toString());
        subject.addProperty("name", profile.name());
        JsonObject state = new JsonObject();
        state.addProperty("serverEpoch", EPOCH);
        state.add("profile", subject);
        state.addProperty("listed", list.isWhiteListed(profile));
        state.addProperty("persisted", persisted);
        state.addProperty("revision", sha(bytes));
        JsonObject snapshot = new JsonObject();
        snapshot.add("target", target);
        snapshot.add("state", state);
        return snapshot;
    }

    private static void requirePrivateDirectory(Path directory) throws IOException {
        if (!Files.isDirectory(directory, LinkOption.NOFOLLOW_LINKS) || !directory.toRealPath().equals(directory) ||
                !Files.getPosixFilePermissions(directory).equals(PosixFilePermissions.fromString("rwx------")) ||
                ((Number) Files.getAttribute(directory, "unix:uid")).longValue() !=
                        new com.sun.security.auth.module.UnixSystem().getUid())
            throw new IOException("unsafe administration directory");
    }

    private static void requirePrivateFile(Path file) throws IOException {
        if (!Files.isRegularFile(file, LinkOption.NOFOLLOW_LINKS) || Files.isSymbolicLink(file) ||
                !Files.getPosixFilePermissions(file).equals(PosixFilePermissions.fromString("rw-------")) ||
                ((Number) Files.getAttribute(file, "unix:uid", LinkOption.NOFOLLOW_LINKS)).longValue() !=
                        new com.sun.security.auth.module.UnixSystem().getUid() ||
                Files.size(file) > 8192) throw new IOException("unsafe administration record");
    }

    private static void writeNew(Path file, JsonObject record) throws IOException {
        try (FileChannel channel = FileChannel.open(file, Set.of(StandardOpenOption.CREATE_NEW, StandardOpenOption.WRITE),
                PosixFilePermissions.asFileAttribute(PosixFilePermissions.fromString("rw-------")))) {
            ByteBuffer bytes = StandardCharsets.UTF_8.encode(record.toString());
            while (bytes.hasRemaining()) channel.write(bytes);
            channel.force(true);
        }
        syncDirectory(file.getParent());
    }

    private static void replace(Path file, JsonObject record) throws IOException {
        Path temporary = file.resolveSibling(file.getFileName() + "." + UUID.randomUUID() + ".tmp");
        writeNew(temporary, record);
        Files.move(temporary, file, StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING);
        syncDirectory(file.getParent());
    }

    private static void syncDirectory(Path directory) throws IOException {
        try (FileChannel channel = FileChannel.open(directory, StandardOpenOption.READ)) { channel.force(true); }
    }

    private static String string(JsonObject object, String key) {
        JsonElement value = object.get(key);
        if (value == null || !value.isJsonPrimitive() || !value.getAsJsonPrimitive().isString()) throw new IllegalArgumentException();
        return value.getAsString();
    }

    private static UUID canonicalUuid(String value) {
        UUID id = UUID.fromString(value);
        if (!id.toString().equals(value)) throw new IllegalArgumentException();
        return id;
    }

    private static void exact(JsonObject object, Set<String> keys) {
        if (object == null || !object.keySet().equals(keys)) throw new IllegalArgumentException();
    }

    private static String sha(byte[] bytes) throws Exception {
        return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(bytes));
    }

    private static JsonObject strictObject(String text) throws IOException {
        try (JsonReader reader = new JsonReader(new StringReader(text))) {
            reader.setStrictness(Strictness.STRICT);
            JsonElement value = read(reader, 0);
            if (reader.peek() != JsonToken.END_DOCUMENT || !value.isJsonObject()) throw new IOException("invalid object");
            return value.getAsJsonObject();
        }
    }

    private static JsonElement read(JsonReader reader, int depth) throws IOException {
        if (depth > 8) throw new IOException("nesting limit");
        return switch (reader.peek()) {
            case BEGIN_ARRAY -> {
                JsonArray array = new JsonArray();
                reader.beginArray();
                while (reader.hasNext()) {
                    if (array.size() >= 32) throw new IOException("array limit");
                    array.add(read(reader, depth + 1));
                }
                reader.endArray();
                yield array;
            }
            case BEGIN_OBJECT -> {
                JsonObject object = new JsonObject();
                reader.beginObject();
                while (reader.hasNext()) {
                    String key = reader.nextName();
                    if (object.has(key)) throw new IOException("duplicate key");
                    object.add(key, read(reader, depth + 1));
                }
                reader.endObject();
                yield object;
            }
            case STRING -> new JsonPrimitive(reader.nextString());
            case BOOLEAN -> new JsonPrimitive(reader.nextBoolean());
            case NUMBER -> new JsonPrimitive(new java.math.BigDecimal(reader.nextString()));
            default -> throw new IOException("unsupported value");
        };
    }
}
