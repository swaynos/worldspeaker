package org.worldspeaker.economy;

import net.fabricmc.loader.api.FabricLoader;
import net.fabricmc.loader.api.ModContainer;
import net.minecraft.core.BlockPos;
import net.minecraft.server.level.ServerPlayer;
import java.util.Map;
import java.util.Set;
import java.util.Collection;
import java.util.Collections;
import java.util.IdentityHashMap;
import java.nio.file.Files;
import java.security.MessageDigest;
import java.util.HexFormat;
import net.fabricmc.loader.api.metadata.ModOrigin;
import java.util.concurrent.ConcurrentHashMap;
import java.util.function.BiPredicate;

/** Unknown mods deny access unless their integration installs an actual read-only access check.
 * A successful check is permission to inspect, never an ownership claim or a transfer grant. */
public final class RepositoryAccessPolicy {
    private static final Map<String, BiPredicate<ServerPlayer, BlockPos>> CHECKS = new ConcurrentHashMap<>();
    // Only the reviewed Fabric artifact and its exact embedded paths. The outer digest covers every child.
    private static final String VOICE_SHA256 = "9e1c93144a3f7498e546102f6786aea6e4992866c4c5d21bd2e0edb702399153";
    private static final Map<String, String> EMBEDDED = Map.ofEntries(
            Map.entry("META-INF/jars/fabric-api-base-2.0.6+fcdff87f02.jar", "fabric-api-base@2.0.6+fcdff87f02"),
            Map.entry("META-INF/jars/fabric-command-api-v2-3.1.2+fcdff87f02.jar", "fabric-command-api-v2@3.1.2+fcdff87f02"),
            Map.entry("META-INF/jars/fabric-key-mapping-api-v1-2.0.8+3434d6d902.jar", "fabric-key-mapping-api-v1@2.0.8+3434d6d902"),
            Map.entry("META-INF/jars/fabric-lifecycle-events-v1-4.1.9+ffef5f6702.jar", "fabric-lifecycle-events-v1@4.1.9+ffef5f6702"),
            Map.entry("META-INF/jars/fabric-networking-api-v1-6.3.8+fcdff87f02.jar", "fabric-networking-api-v1@6.3.8+fcdff87f02"),
            Map.entry("META-INF/jars/fabric-permission-api-v1-1.0.8+fcdff87f02.jar", "fabric-permission-api-v1@1.0.8+fcdff87f02"),
            Map.entry("META-INF/jars/fabric-rendering-v1-27.0.14+901a437c02.jar", "fabric-rendering-v1@27.0.14+901a437c02"),
            Map.entry("META-INF/jars/fabric-resource-loader-v1-3.0.4+fcdff87f02.jar", "fabric-resource-loader-v1@3.0.4+fcdff87f02"),
            Map.entry("META-INF/jars/voicechat-api-2.6.27.jar", "voicechat_api@2.6.27"));
    private static volatile Set<ModContainer> reviewed = Set.of();

    /** Verify once at server startup, never on the slot-read path. */
    public static void initialize() {
        reviewed = Set.of();
        reviewed = review(FabricLoader.getInstance().getAllMods());
    }

    static Set<ModContainer> review(Collection<ModContainer> mods) {
        try {
            var roots = mods.stream().filter(m -> m.getMetadata().getId().equals("voicechat")).toList();
            if (roots.size() != 1) return Set.of();
            var root = roots.getFirst();
            var origin = root.getOrigin();
            if (!root.getMetadata().getVersion().getFriendlyString().equals("2.6.27+26.3") ||
                    origin.getKind() != ModOrigin.Kind.PATH || origin.getPaths().size() != 1) return Set.of();
            var path = origin.getPaths().getFirst();
            if (!Files.isRegularFile(path, java.nio.file.LinkOption.NOFOLLOW_LINKS)) return Set.of();
            var hash = MessageDigest.getInstance("SHA-256");
            try (var stream = new java.security.DigestInputStream(Files.newInputStream(path), hash)) {
                stream.transferTo(java.io.OutputStream.nullOutputStream());
            }
            if (!HexFormat.of().formatHex(hash.digest()).equals(VOICE_SHA256)) return Set.of();
            Set<ModContainer> result = Collections.newSetFromMap(new IdentityHashMap<>());
            result.add(root);
            for (var mod : mods) {
                var child = mod.getOrigin();
                if (child.getKind() != ModOrigin.Kind.NESTED || !"voicechat".equals(child.getParentModId()) ||
                        mod.getContainingMod().orElse(null) != root) continue;
                var metadata = mod.getMetadata();
                if ((metadata.getId() + "@" + metadata.getVersion().getFriendlyString()).equals(
                        EMBEDDED.get(child.getParentSubLocation()))) result.add(mod);
            }
            return Collections.unmodifiableSet(result);
        } catch (Exception unreadable) { return Set.of(); }
    }

    private RepositoryAccessPolicy() {}
    public static void register(String modId, BiPredicate<ServerPlayer, BlockPos> check) {
        if (modId == null || check == null || CHECKS.putIfAbsent(modId, check) != null)
            throw new IllegalArgumentException("duplicate or missing access integration");
    }
    private static boolean infrastructure(ModContainer mod) {
        String id = mod.getMetadata().getId();
        if (java.util.Set.of("minecraft", "java", "fabricloader", "worldspeaker", "fabric-api", "mixinextras").contains(id)) return true;
        // Fabric API's nested modules are infrastructure, not a blanket fabric-* exemption.
        return mod.getContainingMod().map(parent -> parent.getMetadata().getId().equals("fabric-api")).orElse(false);
    }
    public static boolean allows(ServerPlayer player, BlockPos position) {
        try {
            if (player == null || player.isSpectator() || !player.isAlive() || !player.canInteractWithLevel() ||
                    !player.level().mayInteract(player, position) || !player.mayInteract(player.level(), position) ||
                    !player.level().getWorldBorder().isWithinBounds(position)) return false;
            return allowsMods(FabricLoader.getInstance().getAllMods(), reviewed, player, position);
        } catch (RuntimeException unknownProtection) { return false; }
    }

    static boolean allowsMods(Collection<ModContainer> mods, Set<ModContainer> verified,
                              ServerPlayer player, BlockPos position) {
        for (ModContainer mod : mods) {
            var check = CHECKS.get(mod.getMetadata().getId());
            if (check == null && (verified.contains(mod) || infrastructure(mod))) continue;
            if (check == null || !check.test(player, position)) return false;
        }
        return true;
    }
}
