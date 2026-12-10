package org.worldspeaker.economy;

import net.fabricmc.loader.api.FabricLoader;
import net.fabricmc.loader.api.ModContainer;
import net.minecraft.core.BlockPos;
import net.minecraft.server.level.ServerPlayer;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.function.BiPredicate;

/** Unknown mods deny access unless their integration installs an actual read-only access check.
 * A successful check is permission to inspect, never an ownership claim or a transfer grant. */
public final class RepositoryAccessPolicy {
    private static final Map<String, BiPredicate<ServerPlayer, BlockPos>> CHECKS = new ConcurrentHashMap<>();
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
            for (ModContainer mod : FabricLoader.getInstance().getAllMods()) {
                if (infrastructure(mod)) continue;
                var check = CHECKS.get(mod.getMetadata().getId());
                if (check == null || !check.test(player, position)) return false;
            }
            return true;
        } catch (RuntimeException unknownProtection) { return false; }
    }
}
