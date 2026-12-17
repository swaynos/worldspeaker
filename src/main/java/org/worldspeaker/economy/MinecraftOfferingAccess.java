package org.worldspeaker.economy;

import org.worldspeaker.ServerServices;
import org.worldspeaker.WorldspeakerServer;
import org.worldspeaker.bootstrap.InteractionIngress;
import org.worldspeaker.bootstrap.OfferingConversation;
import org.worldspeaker.compat.GateState;
import org.worldspeaker.compat.InteractionPolicy;
import net.minecraft.server.MinecraftServer;
import net.minecraft.server.level.ServerPlayer;
import java.util.UUID;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import java.util.function.Consumer;

/** One bounded lane per active server owner; worker has serialized data only, never world/player access. */
public final class MinecraftOfferingAccess implements OfferingConversation.Access {
    private final ServerServices services;
    private final MinecraftServer server;
    private final Lane lane = new Lane();
    // Server-thread-only callbacks retain game context. They NEVER enter the worker lane.
    private final java.util.Map<UUID, Consumer<OfferingConversation.Assessment>> callbacks = new java.util.HashMap<>();
    private boolean closed;
    private Consumer<OfferingConversation.AssessedOffering> assessmentReceiver;
    private Consumer<OfferingConversation.Context> assessmentStartReceiver;
    void onAssessed(Consumer<OfferingConversation.AssessedOffering> receiver,
                    Consumer<OfferingConversation.Context> started) {
        if (closed || !server.isSameThread() || assessmentReceiver != null)
            throw new IllegalStateException("Assessment owner already installed");
        assessmentReceiver = java.util.Objects.requireNonNull(receiver);
        assessmentStartReceiver = java.util.Objects.requireNonNull(started);
    }
    @Override public void assessmentStarted(OfferingConversation.Context actor) {
        if (!closed && server.isSameThread() && assessmentStartReceiver != null) assessmentStartReceiver.accept(actor);
    }
    @Override public void assessed(OfferingConversation.AssessedOffering offering) {
        if (!closed && server.isSameThread() && assessmentReceiver != null) assessmentReceiver.accept(offering);
    }

    static final class Lane implements AutoCloseable {
        record Completed(UUID id, OfferingConversation.Assessment result) {}
        private final ArrayBlockingQueue<Completed> completed = new ArrayBlockingQueue<>(8);
        private final java.util.concurrent.atomic.AtomicBoolean closed = new java.util.concurrent.atomic.AtomicBoolean();
        private final java.util.concurrent.atomic.AtomicInteger outstanding = new java.util.concurrent.atomic.AtomicInteger();
        private final ThreadPoolExecutor worker = new ThreadPoolExecutor(1, 1, 30, TimeUnit.SECONDS,
                new ArrayBlockingQueue<>(4), task -> { Thread t = new Thread(task, "worldspeaker-offering-assessment"); t.setDaemon(true); return t; });
        // Explicitly static, immutable data-only job: no enclosing Access, callback, player or world reference.
        private record Work(UUID id, String command, String root, String request, boolean verify,
                            ArrayBlockingQueue<Completed> completed,
                            java.util.concurrent.atomic.AtomicBoolean closed,
                            java.util.concurrent.atomic.AtomicInteger outstanding) implements Runnable {
            @Override public void run() {
                var result = RepositoryAssessmentBridge.invoke(command, root, request, verify, 8000);
                if (closed.get() || !completed.offer(new Completed(id, result))) outstanding.decrementAndGet();
            }
        }
        UUID submit(String command, String root, String request, boolean verify) {
            if (closed.get()) return null;
            int previous;
            do { previous = outstanding.get(); if (previous >= 4) return null; }
            while (!outstanding.compareAndSet(previous, previous + 1));
            UUID id = UUID.randomUUID();
            try { worker.execute(new Work(id, command, root, request, verify, completed, closed, outstanding)); return id; }
            catch (RuntimeException full) { outstanding.decrementAndGet(); return null; }
        }
        Completed poll() { var result = completed.poll(); if (result != null) outstanding.decrementAndGet(); return result; }
        @Override public void close() { closed.set(true); worker.shutdownNow(); completed.clear(); }
    }
    public MinecraftOfferingAccess(ServerServices services, MinecraftServer server) { this.services = services; this.server = server; }
    public static OfferingConversation.Context context(ServerServices services, MinecraftServer server, InteractionIngress.SourceFacts source) {
        if (services == null || server == null || !server.isSameThread() || !services.isActive() ||
                !WorldspeakerServer.isActiveServiceOwner(services) || !services.ownsServer(server) || source == null ||
                !source.authenticatedPlayer() || !(source.player() instanceof ServerPlayer player) ||
                server.getPlayerList().getPlayer(source.playerId()) != player || player.level().getServer() != server ||
                player.connection != source.connection() || player.connection.player != player || !player.connection.isAcceptingMessages() ||
                !source.playerId().equals(player.getUUID()) || !source.playerId().equals(player.getGameProfile().id()) ||
                !player.isAlive() || player.isSpectator() ||
                !source.worldId().equals(player.level().dimension().identifier().toString()) ||
                !WorldspeakerServer.isOnlineOrLocalDev(server)) return null;
        if (!((Object) player.connection instanceof org.worldspeaker.bootstrap.ServerConnectionGeneration)) return null;
        var config = services.config();
        var gate = services.gate();
        if (config == null || gate == null || gate.snapshot().state() != GateState.READY ||
                !config.interactionPolicy().allows(source.playerId(), InteractionPolicy.CONVERSE_PERMISSION)) return null;
        return new OfferingConversation.Context(source, player.level(), services, config, services.generation(),
                gate.snapshot().generation(), ((org.worldspeaker.bootstrap.ServerConnectionGeneration) (Object) player.connection).worldspeaker$connectionGeneration(), config.binding().characterId());
    }
    @Override public long now() { return System.nanoTime(); }
    @Override public OfferingConversation.Context current(UUID id) {
        ServerPlayer player = server.getPlayerList().getPlayer(id);
        if (player == null) return null;
        return context(services, server, new InteractionIngress.SourceFacts(true, WorldspeakerServer.isOnlineOrLocalDev(server),
                player.connection != null && player.connection.isAcceptingMessages(), id, player.getGameProfile().name(),
                player.level().dimension().identifier().toString(), player, player.connection));
    }
    @Override public WorldOfferingRepository.Access repository(OfferingConversation.Context context) {
        return new MinecraftOfferingRepository((ServerPlayer) context.source().player());
    }
    private boolean submit(String request, boolean verify, Consumer<OfferingConversation.Assessment> completion) {
        if (closed) return false;
        UUID id = lane.submit(System.getProperty("worldspeaker.economy.command"), System.getProperty("worldspeaker.economy.root"), request, verify);
        if (id == null) return false;
        callbacks.put(id, completion);
        return true;
    }
    @Override public boolean assess(String request, Consumer<OfferingConversation.Assessment> completion) { return submit(request, false, completion); }
    @Override public boolean verify(String context, Consumer<OfferingConversation.Assessment> completion) {
        return submit("{\"schemaVersion\":2,\"context\":\"" + context + "\"}", true, completion);
    }
    @Override public void tick() {
        if (!server.isSameThread()) throw new IllegalStateException("server thread required");
        for (int i = 0; i < 2; i++) {
            var next = lane.poll(); if (next == null) return;
            var callback = callbacks.remove(next.id()); if (callback != null) callback.accept(next.result());
        }
    }
    @Override public void close() { closed = true; lane.close(); callbacks.clear(); }
}
