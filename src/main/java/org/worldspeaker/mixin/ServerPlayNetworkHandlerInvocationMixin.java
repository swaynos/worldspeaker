package org.worldspeaker.mixin;

import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.Unique;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.ModifyArgs;
import org.spongepowered.asm.mixin.injection.invoke.arg.Args;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfo;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfoReturnable;
import org.worldspeaker.bootstrap.InvocationCapture;
import org.worldspeaker.bootstrap.InvocationCaptureContext;
import org.worldspeaker.bootstrap.CaptureHandoffBudget;
import org.worldspeaker.bootstrap.PacketCaptureAccess;
import org.worldspeaker.bootstrap.ServerConnectionGeneration;
import org.worldspeaker.WorldspeakerServer;

import java.util.concurrent.atomic.AtomicLong;
import net.minecraft.network.DisconnectionDetails;
import net.minecraft.network.chat.LastSeenMessages;
import net.minecraft.network.chat.PlayerChatMessage;
import net.minecraft.network.protocol.game.ServerboundChatCommandPacket;
import net.minecraft.network.protocol.game.ServerboundChatCommandSignedPacket;
import net.minecraft.network.protocol.game.ServerboundChatPacket;
import net.minecraft.server.network.ServerGamePacketListenerImpl;

/** Exact pinned 26.3 packet ingress seams; no source text is used to correlate metadata. */
@Mixin(ServerGamePacketListenerImpl.class)
public abstract class ServerPlayNetworkHandlerInvocationMixin implements ServerConnectionGeneration {
    @Unique private static final AtomicLong WORLDSPEAKER$NEXT_CONNECTION_GENERATION = new AtomicLong();
    @Unique private final long worldspeaker$connectionGeneration = worldspeaker$nextConnectionGeneration();

    @Override public long worldspeaker$connectionGeneration() { return worldspeaker$connectionGeneration; }

    @Inject(method = "handleChat", at = @At("HEAD"))
    private void worldspeaker$captureSignedChat(ServerboundChatPacket packet, CallbackInfo ci) {
        PacketCaptureAccess carrier = (PacketCaptureAccess) (Object) packet;
        worldspeaker$attach(carrier, worldspeaker$capture(InvocationCapture.Source.SIGNED_CHAT));
    }

    @Inject(method = "handleChatCommand", at = @At("HEAD"))
    private void worldspeaker$captureUnsignedCommand(ServerboundChatCommandPacket packet, CallbackInfo ci) {
        PacketCaptureAccess carrier = (PacketCaptureAccess) (Object) packet;
        worldspeaker$attach(carrier, worldspeaker$capture(InvocationCapture.Source.UNSIGNED_COMMAND));
    }

    @Inject(method = "handleSignedChatCommand", at = @At("HEAD"))
    private void worldspeaker$captureSignedCommand(ServerboundChatCommandSignedPacket packet, CallbackInfo ci) {
        PacketCaptureAccess carrier = (PacketCaptureAccess) (Object) packet;
        worldspeaker$attach(carrier, worldspeaker$capture(InvocationCapture.Source.SIGNED_COMMAND));
    }

    @Inject(method = "onDisconnect", at = @At("HEAD"))
    private void worldspeaker$retireCaptureHandoffs(DisconnectionDetails info, CallbackInfo ci) {
        CaptureHandoffBudget.retireConnection(this);
    }

    @Inject(method = "getSignedMessage", at = @At("RETURN"), cancellable = true)
    private void worldspeaker$attachChatReceipt(ServerboundChatPacket packet, LastSeenMessages lastSeen,
                                                 CallbackInfoReturnable<PlayerChatMessage> result) {
        InvocationCapture capture = ((PacketCaptureAccess) (Object) packet).worldspeaker$getInvocationCapture();
        PlayerChatMessage message = result.getReturnValue();
        if (capture == null) return;
        if (message == null || !capture.belongsTo(this, worldspeaker$connectionGeneration)) {
            capture.releaseHandoff();
            return;
        }
        if (!((PacketCaptureAccess) (Object) message).worldspeaker$setInvocationCapture(capture)) {
            capture.releaseHandoff();
        }
    }

    @ModifyArgs(method = "handleChatCommand",
            at = @At(value = "INVOKE", target = "Lnet/minecraft/server/network/ServerGamePacketListenerImpl;tryHandleChat(Ljava/lang/String;ZLjava/lang/Runnable;)V"),
            require = 1, allow = 1)
    private void worldspeaker$bindUnsignedCommandReceipt(Args arguments, ServerboundChatCommandPacket packet) {
        InvocationCapture capture = ((PacketCaptureAccess) (Object) packet).worldspeaker$getInvocationCapture();
        arguments.set(2, InvocationCaptureContext.bind(capture, arguments.<Runnable>get(2)));
    }

    @ModifyArgs(method = "handleSignedChatCommand",
            at = @At(value = "INVOKE", target = "Lnet/minecraft/server/network/ServerGamePacketListenerImpl;tryHandleChat(Ljava/lang/String;ZLjava/lang/Runnable;)V"),
            require = 1, allow = 1)
    private void worldspeaker$bindSignedCommandReceipt(Args arguments, ServerboundChatCommandSignedPacket packet) {
        InvocationCapture capture = ((PacketCaptureAccess) (Object) packet).worldspeaker$getInvocationCapture();
        arguments.set(2, InvocationCaptureContext.bind(capture, arguments.<Runnable>get(2)));
    }

    @Unique private static long worldspeaker$nextConnectionGeneration() {
        long next = WORLDSPEAKER$NEXT_CONNECTION_GENERATION.incrementAndGet();
        if (next <= 0) throw new IllegalStateException("network connection generation exhausted");
        return next;
    }

    @Unique private InvocationCapture worldspeaker$capture(InvocationCapture.Source source) {
        InvocationCapture capture = InvocationCapture.captureHandoff(System::nanoTime, System::currentTimeMillis,
                this, worldspeaker$connectionGeneration, source);
        if (capture.handoffCapacityRejected()) WorldspeakerServer.recordCaptureHandoffOverflow();
        return capture;
    }

    @Unique private static void worldspeaker$attach(PacketCaptureAccess carrier, InvocationCapture capture) {
        if (capture != null && !carrier.worldspeaker$setInvocationCapture(capture)) capture.releaseHandoff();
    }
}
