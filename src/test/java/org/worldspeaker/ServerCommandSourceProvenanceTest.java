package org.worldspeaker;

import com.mojang.brigadier.CommandDispatcher;
import com.mojang.brigadier.arguments.StringArgumentType;
import com.mojang.brigadier.builder.LiteralArgumentBuilder;
import com.mojang.brigadier.builder.RequiredArgumentBuilder;
import org.junit.jupiter.api.Test;
import org.worldspeaker.bootstrap.AskCommand;
import org.worldspeaker.bootstrap.CommandSourceOutputProvenance;
import org.worldspeaker.bootstrap.InteractionIngress;
import org.worldspeaker.mixin.ServerCommandSourceOutputAccessor;

import java.util.ArrayList;
import java.util.List;
import net.minecraft.commands.CommandSource;
import net.minecraft.commands.CommandSourceStack;
import net.minecraft.network.chat.Component;
import net.minecraft.server.level.ServerPlayer;
import net.minecraft.world.entity.Entity;
import net.minecraft.world.phys.Vec2;
import net.minecraft.world.phys.Vec3;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertSame;
import static org.junit.jupiter.api.Assertions.assertTrue;

class ServerCommandSourceProvenanceTest {
    @Test
    void vanillaRedirectAndForkRefuseToTheRetainedOutputBeforeReadingTheSubstitutedEntity() throws Exception {
        RecordingOutput originalOutput = new RecordingOutput();
        CommandSourceStack original = new SourceReadGuard(originalOutput);
        CommandSourceStack unchangedEntity = original.withEntity(null);

        assertSame(original, unchangedEntity);
        assertEquals("Server", unchangedEntity.getTextName());
        assertUntrusted(WorldspeakerServer.resolveCommandSource(unchangedEntity,
                "execute as target run worldspeaker ask private-sentinel"));
        assertUntrusted(WorldspeakerServer.resolveCommandSource(unchangedEntity, "worldspeaker ask private-sentinel"));
        assertTrue(CommandSourceOutputProvenance.outputIsCurrentEntity(originalOutput, originalOutput),
                "the original output identifies its own issuer entity");
        assertFalse(CommandSourceOutputProvenance.outputIsCurrentEntity(originalOutput, new Object()),
                "a retained issuer output cannot attest a substituted target entity");

        CommandDispatcher<CommandSourceStack> dispatcher = new CommandDispatcher<>();
        AskCommand.register(dispatcher);
        dispatcher.register(LiteralArgumentBuilder.<CommandSourceStack>literal("execute")
                .then(LiteralArgumentBuilder.<CommandSourceStack>literal("as")
                        .then(RequiredArgumentBuilder.<CommandSourceStack, String>argument("target", StringArgumentType.word())
                                .then(LiteralArgumentBuilder.<CommandSourceStack>literal("run")
                                        .redirect(dispatcher.getRoot(), context -> context.getSource().withEntity(null))))));
        dispatcher.register(LiteralArgumentBuilder.<CommandSourceStack>literal("fork")
                .fork(dispatcher.getRoot(), context -> List.of(context.getSource().withEntity(null))));

        assertEquals(0, dispatcher.execute("execute as target run worldspeaker ask private-sentinel", original));
        dispatcher.execute("fork worldspeaker ask private-sentinel", original);
        assertEquals(0, dispatcher.execute("worldspeaker assess offering", original));
        assertEquals(0, dispatcher.execute("worldspeaker assess reward", original));
        assertEquals(0, dispatcher.execute("execute as target run worldspeaker assess offering", original));
        dispatcher.execute("fork worldspeaker assess reward", original);

        assertTrue(originalOutput.messages.isEmpty(),
                "commands without packet-owned receipt evidence must fail closed before resolving or publishing a source");
    }

    private static void assertUntrusted(InteractionIngress.SourceFacts facts) {
        assertFalse(facts.playerSource());
        assertFalse(facts.authenticatedPlayer());
        assertNull(facts.playerId());
        assertNull(facts.playerName());
        assertNull(facts.worldId());
        assertNull(facts.player());
        assertNull(facts.connection());
    }

    private static final class RecordingOutput implements CommandSource {
        private final List<String> messages = new ArrayList<>();

        @Override public void sendSystemMessage(Component message) { messages.add(message.getString()); }
        @Override public boolean acceptsSuccess() { return false; }
        @Override public boolean acceptsFailure() { return true; }
        @Override public boolean shouldInformAdmins() { return false; }
    }

    private static final class SourceReadGuard extends CommandSourceStack implements ServerCommandSourceOutputAccessor {
        private final CommandSource commandOutput;

        private SourceReadGuard(CommandSource output) {
            super(output, Vec3.ZERO, Vec2.ZERO, null,
                    net.minecraft.server.permissions.PermissionSet.ALL_PERMISSIONS, Component.literal("Server"), null);
            this.commandOutput = output;
        }

        @Override
        public CommandSource worldspeaker$getCommandOutput() {
            return commandOutput;
        }

        @Override
        public Entity getEntity() {
            throw new AssertionError("untrusted command sources must be refused before reading the substituted entity");
        }

        @Override
        public ServerPlayer getPlayer() {
            throw new AssertionError("untrusted command sources must be refused before resolving a player target");
        }
    }
}
