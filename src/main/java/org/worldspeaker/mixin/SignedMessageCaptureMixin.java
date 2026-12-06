package org.worldspeaker.mixin;

import net.minecraft.network.chat.Component;
import net.minecraft.network.chat.FilterMask;
import net.minecraft.network.chat.PlayerChatMessage;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.Unique;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfoReturnable;
import org.worldspeaker.bootstrap.InvocationCapture;
import org.worldspeaker.bootstrap.PacketCaptureAccess;

@Mixin(PlayerChatMessage.class)
public abstract class SignedMessageCaptureMixin implements PacketCaptureAccess {
    @Unique private volatile InvocationCapture worldspeaker$invocationCapture;

    @Override public InvocationCapture worldspeaker$getInvocationCapture() { return worldspeaker$invocationCapture; }

    @Override public boolean worldspeaker$setInvocationCapture(InvocationCapture capture) {
        if (capture == null) return false;
        synchronized (this) {
            if (worldspeaker$invocationCapture != null) return false;
            worldspeaker$invocationCapture = capture;
            return true;
        }
    }

    @Inject(method = "withUnsignedContent", at = @At("RETURN"))
    private void worldspeaker$copyUnsignedContent(Component content, CallbackInfoReturnable<PlayerChatMessage> result) {
        worldspeaker$copy(result.getReturnValue());
    }

    @Inject(method = "removeUnsignedContent", at = @At("RETURN"))
    private void worldspeaker$copyWithoutUnsigned(CallbackInfoReturnable<PlayerChatMessage> result) {
        worldspeaker$copy(result.getReturnValue());
    }

    @Inject(method = "filter(Lnet/minecraft/network/chat/FilterMask;)Lnet/minecraft/network/chat/PlayerChatMessage;", at = @At("RETURN"))
    private void worldspeaker$copyFilterMask(FilterMask mask, CallbackInfoReturnable<PlayerChatMessage> result) {
        worldspeaker$copy(result.getReturnValue());
    }

    @Inject(method = "filter(Z)Lnet/minecraft/network/chat/PlayerChatMessage;", at = @At("RETURN"))
    private void worldspeaker$copyFilterMaskEnabled(boolean enabled, CallbackInfoReturnable<PlayerChatMessage> result) {
        worldspeaker$copy(result.getReturnValue());
    }

    @Inject(method = "removeSignature", at = @At("RETURN"))
    private void worldspeaker$copyStrippedSignature(CallbackInfoReturnable<PlayerChatMessage> result) {
        worldspeaker$copy(result.getReturnValue());
    }

    @Unique private void worldspeaker$copy(PlayerChatMessage copied) {
        if (copied != null && (Object) copied != this) {
            ((PacketCaptureAccess) (Object) copied).worldspeaker$setInvocationCapture(worldspeaker$invocationCapture);
        }
    }
}
