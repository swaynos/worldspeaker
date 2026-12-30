package org.worldspeaker.administration.mixin;
import net.minecraft.server.MinecraftServer;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.Unique;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfoReturnable;
import org.worldspeaker.administration.WorldSaveRevisionAccess;

@Mixin(MinecraftServer.class)
public abstract class WorldSaveRevisionMixin implements WorldSaveRevisionAccess {
    @Unique private long worldspeakerAdministration$saveRevision;
    @Override public long worldspeakerAdministration$saveRevision() { return worldspeakerAdministration$saveRevision; }
    @Inject(method="saveEverything",at=@At("HEAD"))
    private void worldspeakerAdministration$attempt(CallbackInfoReturnable<Boolean> callback) {
        if (worldspeakerAdministration$saveRevision != Long.MAX_VALUE) worldspeakerAdministration$saveRevision++;
    }
}
