package org.worldspeaker.fixture;
import com.google.gson.JsonObject;
import net.fabricmc.api.ModInitializer;
import net.fabricmc.fabric.api.command.v2.CommandRegistrationCallback;
import net.minecraft.commands.Commands;
import net.minecraft.network.chat.Component;
import net.minecraft.server.MinecraftServer;
import org.worldspeaker.compat.CompanionConfig;
import org.worldspeaker.compat.InteractionPolicy;
import org.worldspeaker.compat.CompatibilityGate;
import java.util.UUID;

/** Read-only fixture observation of the real running mod. No parser or class substitution. */
public final class GenerationObserver implements ModInitializer {
    @Override public void onInitialize() {
        if (!Boolean.getBoolean("worldspeaker.fixture.coherent")) return;
        CommandRegistrationCallback.EVENT.register((dispatcher, registry, environment) ->
            dispatcher.register(Commands.literal("wsgenerationfixture").executes(context -> {
                JsonObject result = new JsonObject();
                try {
                    Class<?> entry = Class.forName("org.worldspeaker.WorldspeakerServer");
                    var method = entry.getDeclaredMethod("servicesFor", MinecraftServer.class);
                    method.setAccessible(true);
                    Object services = method.invoke(null, context.getSource().getServer());
                    CompanionConfig config = services == null ? null :
                        (CompanionConfig) services.getClass().getMethod("config").invoke(services);
                    result.addProperty("loaded", config != null);
                    if (config != null) {
                        result.addProperty("bundleDigest", config.configSetSha256());
                        result.addProperty("allowsA", config.interactionPolicy().allows(UUID.fromString(
                            "00000000-0000-4000-8000-000000000001"), InteractionPolicy.CONVERSE_PERMISSION));
                        result.addProperty("allowsB", config.interactionPolicy().allows(UUID.fromString(
                            "00000000-0000-4000-8000-000000000002"), InteractionPolicy.CONVERSE_PERMISSION));
                        result.addProperty("allAuthenticated", config.interactionPolicy().allAuthenticatedPlayers());
                        result.addProperty("abilityRevision", config.abilityPolicy().revision());
                        CompatibilityGate gate = (CompatibilityGate) services.getClass().getMethod("gate").invoke(services);
                        result.addProperty("gate", gate.snapshot().state().name());
                        result.addProperty("reason", gate.snapshot().reasonCode());
                    }
                } catch (Exception unavailable) {
                    result.addProperty("observationUnavailable", true);
                    result.addProperty("failureType", unavailable.getClass().getSimpleName());
                }
                context.getSource().sendSuccess(() -> Component.literal("WSGENERATION:" + result), false);
                return 1;
            })));
    }
}
