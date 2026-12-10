package org.worldspeaker.economy;

import net.minecraft.core.BlockPos;
import net.minecraft.core.registries.BuiltInRegistries;
import net.minecraft.server.level.ServerPlayer;
import net.minecraft.world.Container;
import net.minecraft.world.RandomizableContainer;
import net.minecraft.world.item.ItemStack;
import net.minecraft.world.level.block.ChestBlock;
import net.minecraft.world.level.block.entity.BaseContainerBlockEntity;
import net.minecraft.world.level.block.entity.BlockEntity;
import net.minecraft.world.level.block.state.properties.ChestType;
import net.minecraft.world.phys.BlockHitResult;
import net.minecraft.world.phys.HitResult;

/** Pinned 26.3 production adapter. Does not open menus, unlock, generate loot, load chunks or mutate slots. */
public final class MinecraftOfferingRepository implements WorldOfferingRepository.Access {
    private final ServerPlayer player;
    public MinecraftOfferingRepository(ServerPlayer player) { this.player = player; }
    private static BlockPos block(WorldOfferingRepository.Position p) { return new BlockPos(p.x(), p.y(), p.z()); }
    private static WorldOfferingRepository.Position position(BlockPos p) { return new WorldOfferingRepository.Position(p.getX(), p.getY(), p.getZ()); }
    @Override public WorldOfferingRepository.Hit look() {
        if (!player.level().getServer().isSameThread()) throw new IllegalStateException("server thread required");
        // Uses current authoritative eye position and view vector; never accepts model/client coordinates.
        double reach = Math.min(6.0, player.blockInteractionRange());
        if (!Double.isFinite(reach) || reach <= 0) return null;
        var eye = player.getEyePosition();
        var end = eye.add(player.getViewVector(1.0F).scale(reach));
        // At most four intersected x/z chunks. Vanilla clip must not cause a chunk load.
        for (int x = Math.floorDiv((int) Math.floor(Math.min(eye.x, end.x)), 16); x <= Math.floorDiv((int) Math.floor(Math.max(eye.x, end.x)), 16); x++)
            for (int z = Math.floorDiv((int) Math.floor(Math.min(eye.z, end.z)), 16); z <= Math.floorDiv((int) Math.floor(Math.max(eye.z, end.z)), 16); z++)
                if (!player.level().isLoaded(new BlockPos(x * 16, (int) Math.floor(eye.y), z * 16))) return null;
        HitResult hit = player.pick(reach, 1.0F, false);
        if (!(hit instanceof BlockHitResult target) || hit.getType() != HitResult.Type.BLOCK) return null;
        return new WorldOfferingRepository.Hit(position(target.getBlockPos()), true,
                player.isWithinBlockInteractionRange(target.getBlockPos(), 0));
    }
    @Override public boolean loaded(WorldOfferingRepository.Position p) { return player.level().isLoaded(block(p)); }
    @Override public WorldOfferingRepository.Part part(WorldOfferingRepository.Position p) {
        BlockPos pos = block(p);
        if (!loaded(p)) return null;
        var level = player.level();
        var state = level.getBlockState(pos);
        BlockEntity entity = level.getBlockEntity(pos);
        if (!(entity instanceof BaseContainerBlockEntity container) || entity.isRemoved() || entity.getLevel() != level) return null;
        String id = BuiltInRegistries.BLOCK.getKey(state.getBlock()).toString();
        String kind;
        if (id.equals("minecraft:chest")) kind = "chest";
        else if (id.equals("minecraft:trapped_chest")) kind = "trapped chest";
        else if (id.equals("minecraft:barrel")) kind = "barrel";
        else if (id.startsWith("minecraft:") && (id.equals("minecraft:shulker_box") || id.endsWith("_shulker_box"))) kind = "shulker box";
        else return null; // ender chests and portable inventories are not repositories
        WorldOfferingRepository.Position partner = null;
        boolean obstructed = false;
        if (state.getBlock() instanceof ChestBlock && state.getValue(ChestBlock.TYPE) != ChestType.SINGLE)
            partner = position(ChestBlock.getConnectedBlockPos(pos, state));
        if (state.getBlock() instanceof ChestBlock chest) {
            if (partner != null && !loaded(partner)) return null;
            Container composed = ChestBlock.getContainer(chest, state, level, pos, false);
            if (composed == null || partner != null && (!(composed instanceof net.minecraft.world.CompoundContainer pair) || !pair.contains(container))) return null;
            obstructed = ChestBlock.isChestBlockedAt(level, pos);
        }
        // Shulker opening clearance has nontrivial entity interactions: conservatively unsupported for now.
        if (kind.equals("shulker box")) return null;
        boolean pendingLoot = container instanceof RandomizableContainer random && random.getLootTable() != null;
        if (container.isLocked() || pendingLoot) return null; // no inventory-backed unlocking or loot generation
        return new WorldOfferingRepository.Part(p, entity, kind, container.getContainerSize(),
                RepositoryAccessPolicy.allows(player, pos) && player.isWithinBlockInteractionRange(pos, 0) && container.stillValid(player),
                container.isLocked(), pendingLoot, obstructed, partner);
    }
    @Override public ItemStack item(WorldOfferingRepository.Part part, int slot) {
        BlockEntity entity = player.level().getBlockEntity(block(part.position()));
        if (entity != part.identity() || entity.isRemoved() || !(entity instanceof Container container) ||
                entity instanceof RandomizableContainer random && random.getLootTable() != null)
            throw new IllegalArgumentException("repository changed");
        return container.getItem(slot);
    }
}
