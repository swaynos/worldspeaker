package org.worldspeaker.administration.mixin;

import net.minecraft.world.level.storage.PrimaryLevelData;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.Unique;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfo;
import org.worldspeaker.administration.MutationRevisionAccess;

@Mixin(PrimaryLevelData.class)
public abstract class DifficultyMutationRevisionMixin implements MutationRevisionAccess {
    @Unique private long worldspeakerAdministration$difficultyRevision;
    @Override public long worldspeakerAdministration$revision() { return worldspeakerAdministration$difficultyRevision; }
    @Inject(method = {"setDifficulty", "setDifficultyLocked"}, at = @At("TAIL"))
    private void worldspeakerAdministration$changed(CallbackInfo info) {
        if (worldspeakerAdministration$difficultyRevision != Long.MAX_VALUE) worldspeakerAdministration$difficultyRevision++;
    }
}
