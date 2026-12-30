package org.worldspeaker.administration.mixin;

import net.minecraft.world.level.gamerules.GameRules;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.Unique;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfo;
import org.worldspeaker.administration.MutationRevisionAccess;

@Mixin(GameRules.class)
public abstract class GameruleMutationRevisionMixin implements MutationRevisionAccess {
    @Unique private long worldspeakerAdministration$revision;
    @Override public long worldspeakerAdministration$revision() { return worldspeakerAdministration$revision; }
    @Inject(method = {"set", "setAll"}, at = @At("TAIL"))
    private void worldspeakerAdministration$changed(CallbackInfo info) {
        if (worldspeakerAdministration$revision != Long.MAX_VALUE) worldspeakerAdministration$revision++;
    }
}
