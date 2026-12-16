package org.worldspeaker.economy;

import java.io.IOException;
import java.util.concurrent.CompletableFuture;
import java.util.function.Consumer;
import net.minecraft.core.BlockPos;
import net.minecraft.nbt.CompoundTag;
import net.minecraft.server.level.ServerLevel;
import net.minecraft.world.level.ChunkPos;
import net.minecraft.world.level.block.entity.BaseContainerBlockEntity;
import net.minecraft.world.level.block.entity.BlockEntity;
import static org.worldspeaker.economy.ExchangeJournal.*;

/** One outstanding persisted observation per coordinator. Tick only on the server thread. */
final class SavedContainers {
    private record Read(ServerLevel level, ExchangeCoordinator.Containers pair, Consumer<State> callback, long deadline) {}
    private Read pending;
    private CompletableFuture<CompoundTag> disk;
    private long nextAttempt;

    void begin(ServerLevel level, ExchangeCoordinator.Containers pair, Consumer<State> callback) {
        if (!level.getServer().isSameThread() || pending != null || pair.source()==pair.destination() ||
                !ChunkPos.containing(pair.source().getBlockPos()).contains(pair.destination().getBlockPos()))
            throw new IllegalStateException("One loaded chunk required");
        pending = new Read(level, pair, callback, System.nanoTime()+120_000_000_000L);
        nextAttempt = System.nanoTime();
    }
    private static boolean attached(ServerLevel level, BaseContainerBlockEntity block) {
        return !block.isRemoved() && block.getLevel()==level && level.isLoaded(block.getBlockPos()) &&
                level.getBlockEntity(block.getBlockPos())==block;
    }
    private static Evidence decode(CompoundTag chunk, BaseContainerBlockEntity live, ServerLevel level) throws IOException {
        BlockPos pos=live.getBlockPos();
        CompoundTag found=null;
        for (var tag:chunk.getList("block_entities").orElseThrow()) {
            if (!(tag instanceof CompoundTag entry)) throw new IOException("Invalid block record");
            if (entry.getInt("x").orElseThrow()!=pos.getX() || entry.getInt("y").orElseThrow()!=pos.getY() ||
                    entry.getInt("z").orElseThrow()!=pos.getZ()) continue;
            if (found!=null) throw new IOException("Duplicate block record");
            found=entry;
        }
        if (found==null || !(BlockEntity.loadStatic(pos,live.getBlockState(),found.copy(),level.registryAccess())
                instanceof BaseContainerBlockEntity restored) || restored.getType()!=live.getType()) return null;
        return ContainerReceipts.capture(restored,level.registryAccess());
    }
    void tick() {
        Read r=pending;
        if (r==null) return;
        var level=r.level();
        if (!level.getServer().isSameThread()) throw new IllegalStateException("Server thread required");
        State result=null;
        try {
            var pair=r.pair();
            var pos=ChunkPos.containing(pair.source().getBlockPos());
            var cache=level.getChunkSource();
            long now=System.nanoTime();
            if (now-r.deadline()>=0 || !attached(level,pair.source()) || !attached(level,pair.destination()))
                throw new IOException("Observation expired or unloaded");
            if (disk==null) {
                if (now-nextAttempt<0) return;
                var chunk=cache.getChunkNow(pos.x(),pos.z());
                if (chunk==null) throw new IOException("Unavailable chunk");
                // Wait for vanilla to schedule its dirty chunk. Never force a world save.
                if (chunk.isUnsaved()) return;
                var storage=cache.chunkMap;
                disk=storage.synchronize(true).thenCompose(v->storage.read(pos))
                        .thenCompose(data->storage.synchronize(true).thenApply(v->data.orElseThrow()));
                return;
            }
            if (!disk.isDone()) return;
            var tag=disk.join();
            if (tag.getInt("xPos").orElseThrow()!=pos.x() || tag.getInt("zPos").orElseThrow()!=pos.z())
                throw new IOException("Wrong chunk");
            var saved=new State(decode(tag,pair.source(),level),decode(tag,pair.destination(),level));
            if (!saved.equals(pair.capture())) throw new IOException("Saved image differs");
            result=saved;
        } catch (IOException | RuntimeException unverifiable) {
            // No live-state substitution. Leave the journal obligation for explicit resolution.
        }
        pending=null;
        disk=null;
        r.callback().accept(result);
    }
}
