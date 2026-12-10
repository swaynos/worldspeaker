package org.worldspeaker.economy;

import com.mojang.brigadier.CommandDispatcher;
import net.minecraft.commands.CommandSourceStack;
import com.mojang.brigadier.builder.LiteralArgumentBuilder;
import net.minecraft.network.chat.Component;
import net.minecraft.server.level.ServerPlayer;
import org.worldspeaker.WorldspeakerServer;
import org.worldspeaker.bootstrap.InteractionIngress;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;

/** Independent of companion/model availability. No inventory or world mutations. */
public final class PlayerAssessmentCommand {
    private static final Set<UUID> PENDING = ConcurrentHashMap.newKeySet();
    private static final ArrayBlockingQueue<Completion> COMPLETED = new ArrayBlockingQueue<>(8);
    private record Completion(net.minecraft.server.MinecraftServer server, ServerPlayer player,
                              net.minecraft.server.network.ServerGamePacketListenerImpl connection,
                              UUID playerId, String side, String token) {}

    /** Bounded existing Fabric tick handoff; never uses MinecraftServer.execute's unbounded queue. */
    public static void tick(net.minecraft.server.MinecraftServer server) {
        for (int index = 0; index < 2; index++) {
            Completion result = COMPLETED.poll();
            if (result == null) return;
            try {
                if (result.server() == server && server.getPlayerList().getPlayer(result.playerId()) == result.player() &&
                        result.player().connection == result.connection() && result.connection().isAcceptingMessages())
                    result.player().sendSystemMessage(Component.literal(PlayerAssessmentBridge.message(result.token(), result.side())));
            } finally { PENDING.remove(result.playerId()); }
        }
    }
    private static final ThreadPoolExecutor WORKER = new ThreadPoolExecutor(1, 1, 30, TimeUnit.SECONDS,
            new ArrayBlockingQueue<>(4), task -> {
                Thread thread = new Thread(task, "worldspeaker-player-assessment");
                thread.setDaemon(true);
                return thread;
            });
    private PlayerAssessmentCommand() {}

    public static void register(CommandDispatcher<CommandSourceStack> dispatcher) {
        dispatcher.register(LiteralArgumentBuilder.<CommandSourceStack>literal("worldspeaker").then(LiteralArgumentBuilder.<CommandSourceStack>literal("assess")
                .then(LiteralArgumentBuilder.<CommandSourceStack>literal("offering").executes(context -> execute(context.getSource(), context.getInput(), "offering")))
                .then(LiteralArgumentBuilder.<CommandSourceStack>literal("reward").executes(context -> execute(context.getSource(), context.getInput(), "reward")))));
    }

    public static boolean authorized(InteractionIngress.SourceFacts facts) {
        return facts != null && facts.authenticatedPlayer();
    }

    private static int execute(CommandSourceStack source, String input, String side) {
        var facts = WorldspeakerServer.assessmentSource(source, input);
        if (!authorized(facts) || !(facts.player() instanceof ServerPlayer player)) return 0;
        var server = source.getServer();
        if (server == null || !server.isSameThread()) return 0;
        if (side.equals("offering")) {
            player.sendSystemMessage(Component.literal("To make an offering, address the character in chat and ask to offer or trade. Choose a chest in the world, not an item you carry. Nothing will be taken."));
            return 0;
        }
        String request;
        try { request = PlayerAssessmentSnapshot.capture(player.getUUID(), side, player.getMainHandItem()); }
        catch (RuntimeException invalid) {
            player.sendSystemMessage(Component.literal(PlayerAssessmentBridge.message("UNRESOLVED", side)));
            return 0;
        }
        UUID playerId = player.getUUID();
        if (!PENDING.add(playerId)) return 0;
        var connection = player.connection;
        try {
            WORKER.execute(() -> {
                String token = PlayerAssessmentBridge.assess(request);
                if (!COMPLETED.offer(new Completion(server, player, connection, playerId, side, token)))
                    PENDING.remove(playerId);
            });
        } catch (RuntimeException busy) {
            PENDING.remove(playerId);
            player.sendSystemMessage(Component.literal(PlayerAssessmentBridge.message("UNAVAILABLE", side)));
            return 0;
        }
        return 1;
    }
}
