package org.worldspeaker.administration.mixin;

import net.minecraft.world.level.storage.PrimaryLevelData;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.Unique;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfo;
import org.worldspeaker.administration.WorldSpawnRevisionAccess;

@Mixin(PrimaryLevelData.class)
public abstract class WorldSpawnMutationRevisionMixin implements WorldSpawnRevisionAccess {
    @Unique private long worldspeakerAdministration$spawnRevision;
    @Override public long worldspeakerAdministration$spawnRevision() { return worldspeakerAdministration$spawnRevision; }
    @Inject(method = "setSpawn", at = @At("TAIL"))
    private void worldspeakerAdministration$changed(CallbackInfo info) {
        if (worldspeakerAdministration$spawnRevision != Long.MAX_VALUE) worldspeakerAdministration$spawnRevision++;
    }
}
