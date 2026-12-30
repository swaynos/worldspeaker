package org.worldspeaker.administration.fixture;

import com.google.gson.JsonObject;
import com.mojang.authlib.GameProfile;
import net.fabricmc.api.ModInitializer;
import net.fabricmc.fabric.api.command.v2.CommandRegistrationCallback;
import net.fabricmc.fabric.api.event.lifecycle.v1.ServerLifecycleEvents;
import net.minecraft.commands.Commands;
import net.minecraft.network.Connection;
import net.minecraft.network.chat.Component;
import net.minecraft.network.protocol.Packet;
import net.minecraft.network.protocol.PacketFlow;
import net.minecraft.server.MinecraftServer;
import net.minecraft.server.level.ClientInformation;
import net.minecraft.server.level.ServerPlayer;
import net.minecraft.server.network.CommonListenerCookie;
import net.minecraft.server.network.ServerGamePacketListenerImpl;
import net.minecraft.server.players.NameAndId;
import net.minecraft.util.ProblemReporter;
import net.minecraft.world.item.ItemStack;
import net.minecraft.world.item.Items;
import net.minecraft.world.level.storage.TagValueInput;

import java.net.InetSocketAddress;
import java.net.SocketAddress;
import java.util.UUID;

/** Test-only mod. Never included in the administrative deployment artifact. */
public final class PlayerFixture implements ModInitializer {
    private static ServerPlayer player;
    private static ServerPlayer other;
    private static boolean tickPlayers;
    private static final class FixtureConnection extends Connection {
        private boolean connected = true;
        FixtureConnection() { super(PacketFlow.SERVERBOUND); }
        @Override public void send(Packet<?> packet) {}
        @Override public void send(Packet<?> packet, io.netty.channel.ChannelFutureListener listener) { send(packet, listener, true); }
        @Override public void send(Packet<?> packet, io.netty.channel.ChannelFutureListener listener, boolean flush) {
            // Fixture-only successful packet completion, not an authenticated client.
            if (listener != null) {
                var channel = new io.netty.channel.embedded.EmbeddedChannel();
                try { listener.operationComplete(channel.newSucceededFuture()); }
                catch (Exception failed) { throw new IllegalStateException("fixture packet completion failed"); }
                finally { channel.finishAndReleaseAll(); }
            }
        }
        @Override public void disconnect(net.minecraft.network.DisconnectionDetails details) { connected = false; }
        @Override public void setReadOnly() {}
        @Override public void handleDisconnection() {}
        @Override public boolean isConnected() { return connected; }
        @Override public void flushChannel() {}
        @Override public SocketAddress getRemoteAddress() { return new InetSocketAddress("127.0.0.1", 1); }
    }
    @Override public void onInitialize() {
        if (!"true".equals(System.getProperty("worldspeaker.fixture.players"))) throw new IllegalStateException("Fixture-only mod");
        ServerLifecycleEvents.SERVER_STARTED.register(PlayerFixture::join);
        // Fake connections are not registered network listeners. Opt in to the
        // vanilla player tick that a real listener normally supplies.
        net.fabricmc.fabric.api.event.lifecycle.v1.ServerTickEvents.END_SERVER_TICK.register(server -> {
            if (tickPlayers) for (var subject : new ServerPlayer[]{player, other})
                if (subject != null && subject.connection.isAcceptingMessages()) subject.doTick();
        });
        CommandRegistrationCallback.EVENT.register((dispatcher, access, environment) ->
                dispatcher.register(Commands.literal("wsplayerfixture").requires(source -> source.getEntity() == null)
                        .then(Commands.literal("tickplayers").executes(c -> { tickPlayers = true; return 1; }))
                        .then(Commands.literal("lockdifficulty").executes(c -> {
                            var server = c.getSource().getServer(); server.setDifficultyLocked(true);
                            server.saveAllChunks(true, true, false); return 1;
                        }))
                        .then(Commands.literal("unlockdifficulty").executes(c -> {
                            var server = c.getSource().getServer(); server.setDifficultyLocked(false);
                            server.saveAllChunks(true, true, false); return 1;
                        }))
                        .then(Commands.literal("inspect").executes(c -> {
                            JsonObject result = new JsonObject();
                            result.addProperty("mode", player.gameMode().getName());
                            int diamonds = 0;
                            for (int slot = 0; slot < 36; slot++)
                                if (player.getInventory().getItem(slot).is(Items.DIAMOND)) diamonds += player.getInventory().getItem(slot).getCount();
                            result.addProperty("diamonds", diamonds);
                            result.addProperty("inventorySize", player.getInventory().getContainerSize());
                            result.addProperty("dimension", player.level().dimension().identifier().toString());
                            result.addProperty("x", player.getX()); result.addProperty("y", player.getY()); result.addProperty("z", player.getZ());
                            result.addProperty("otherX", other.getX()); result.addProperty("otherY", other.getY()); result.addProperty("otherZ", other.getZ());
                            result.addProperty("connected", player.connection.isAcceptingMessages());
                            result.addProperty("otherConnected", other.connection.isAcceptingMessages());
                            result.addProperty("operator", c.getSource().getServer().getPlayerList().isOp(new NameAndId(player.getGameProfile())));
                            result.addProperty("otherOperator", c.getSource().getServer().getPlayerList().isOp(new NameAndId(other.getGameProfile())));
                            c.getSource().sendSuccess(() -> Component.literal("WSFIXTURE:" + result), false);
                            return 1;
                        }))
                        .then(Commands.literal("world").executes(c -> {
                            var server = c.getSource().getServer();
                            var level = server.overworld();
                            var clock = level.clockManager().getInstance(level.dimensionType().defaultClock().orElseThrow());
                            var weather = server.getWeatherData();
                            JsonObject result = new JsonObject();
                            result.addProperty("ticks", clock.totalTicks());
                            result.addProperty("gameTime", level.getLevelData().getGameTime());
                            result.addProperty("weather", weather.isThundering() ? "thunder" : weather.isRaining() ? "rain" : "clear");
                            result.addProperty("clearTicks", weather.getClearWeatherTime());
                            result.addProperty("rainTicks", weather.getRainTime());
                            c.getSource().sendSuccess(() -> Component.literal("WSWORLD:" + result), false);
                            return 1;
                        }))
                        .then(Commands.literal("configuration").executes(c -> {
                            var server = c.getSource().getServer();
                            JsonObject result = new JsonObject();
                            result.addProperty("maxPlayers", server.getPlayerList().getMaxPlayers());
                            result.addProperty("motd", server.getMotd());
                            result.addProperty("viewDistance", server.getPlayerList().getViewDistance());
                            result.addProperty("simulationDistance", server.getPlayerList().getSimulationDistance());
                            c.getSource().sendSuccess(() -> Component.literal("WSCONFIG:" + result), false);
                            return 1;
                        }))
                        .then(Commands.literal("settime").executes(c -> {
                            var level = c.getSource().getServer().overworld();
                            level.clockManager().setTotalTicks(level.dimensionType().defaultClock().orElseThrow(), 3000);
                            return 1;
                        }))
                        .then(Commands.literal("fill").executes(c -> {
                            for (int slot = 0; slot < 36; slot++) player.getInventory().setItem(slot, new ItemStack(Items.STONE, 64));
                            c.getSource().getServer().getPlayerList().saveAll();
                            return 1;
                        }))
                        .then(Commands.literal("clear").executes(c -> {
                            for (int slot = 0; slot < 36; slot++) player.getInventory().setItem(slot, ItemStack.EMPTY);
                            c.getSource().getServer().getPlayerList().saveAll();
                            return 1;
                        }))));
    }
    private static void join(MinecraftServer server) {
        player = create(server, UUID.fromString(System.getProperty("worldspeaker.fixture.player")), "AdminFixture", 0);
        other = create(server, UUID.fromString(System.getProperty("worldspeaker.fixture.other")), "OtherFixture", 12);
        server.getPlayerList().saveAll();
    }
    private static ServerPlayer create(MinecraftServer server, UUID id, String name, double x) {
        var profiles = server.services().nameToIdCache();
        GameProfile profile = new GameProfile(id, name);
        profiles.add(new NameAndId(profile));
        var saved = server.getPlayerList().loadPlayerData(new NameAndId(profile));
        var level = saved.map(tag -> server.getLevel(net.minecraft.resources.ResourceKey.create(
                net.minecraft.core.registries.Registries.DIMENSION, net.minecraft.resources.Identifier.parse(
                        tag.getStringOr(ServerPlayer.TAG_DIMENSION, "minecraft:overworld"))))).orElse(server.overworld());
        ServerPlayer created = new ServerPlayer(server, level, profile, ClientInformation.createDefault());
        created.connection = new ServerGamePacketListenerImpl(server, new FixtureConnection(), created,
                CommonListenerCookie.createInitial(profile, false));
        saved.ifPresent(tag -> created.load(TagValueInput.create(ProblemReporter.DISCARDING, server.registryAccess(), tag)));
        server.getPlayerList().getPlayers().add(created);
        server.getPlayerList().getPlayersByUUID().put(id, created);
        if (saved.isEmpty()) created.setPos(x, 70, x);
        created.setNoGravity(true);
        level.addNewPlayer(created);
        return created;
    }
}
