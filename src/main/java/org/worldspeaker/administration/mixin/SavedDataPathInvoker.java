package org.worldspeaker.administration.mixin;

import java.nio.file.Path;
import net.minecraft.resources.Identifier;
import net.minecraft.world.level.storage.SavedDataStorage;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.gen.Invoker;

@Mixin(SavedDataStorage.class)
public interface SavedDataPathInvoker {
    @Invoker("getDataFile")
    Path worldspeakerAdministration$dataFile(Identifier id);
}
