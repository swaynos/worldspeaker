package org.worldspeaker.administration.mixin;

import net.minecraft.world.level.border.WorldBorder;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.Unique;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfo;
import org.worldspeaker.administration.MutationRevisionAccess;

@Mixin(WorldBorder.class)
public abstract class BorderMutationRevisionMixin implements MutationRevisionAccess {
    @Unique private long worldspeakerAdministration$revision;
    @Override public long worldspeakerAdministration$revision() { return worldspeakerAdministration$revision; }
    @Inject(method = {"setSize", "lerpSizeBetween", "setCenter", "setSafeZone", "setDamagePerBlock",
            "setWarningTime", "setWarningBlocks", "setAbsoluteMaxSize"}, at = @At("TAIL"))
    private void worldspeakerAdministration$changed(CallbackInfo info) {
        if (worldspeakerAdministration$revision != Long.MAX_VALUE) worldspeakerAdministration$revision++;
    }
}
