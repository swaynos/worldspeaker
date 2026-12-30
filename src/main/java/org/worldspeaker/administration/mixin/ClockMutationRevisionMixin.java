package org.worldspeaker.administration.mixin;

import net.minecraft.world.clock.ServerClockManager;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.Unique;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfo;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfoReturnable;
import org.worldspeaker.administration.MutationRevisionAccess;

@Mixin(ServerClockManager.class)
public abstract class ClockMutationRevisionMixin implements MutationRevisionAccess {
    @Unique private long worldspeakerAdministration$revision;
    @Override public long worldspeakerAdministration$revision() { return worldspeakerAdministration$revision; }
    @Unique private void worldspeakerAdministration$bump() {
        if (worldspeakerAdministration$revision != Long.MAX_VALUE) worldspeakerAdministration$revision++;
    }
    @Inject(method = {"setTotalTicks", "addTicks", "setPaused", "setRate"}, at = @At("TAIL"))
    private void worldspeakerAdministration$changed(CallbackInfo info) { worldspeakerAdministration$bump(); }
    @Inject(method = "moveToTimeMarker", at = @At("TAIL"))
    private void worldspeakerAdministration$moved(CallbackInfoReturnable<ServerClockManager.MoveResult> info) {
        worldspeakerAdministration$bump();
    }
}
