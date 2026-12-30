package org.worldspeaker.administration.mixin;

import net.minecraft.commands.CommandSource;
import net.minecraft.commands.CommandSourceStack;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.gen.Accessor;

@Mixin(CommandSourceStack.class)
public interface WhitelistBridgeSourceAccessor {
    @Accessor("source")
    CommandSource worldspeakerAdministration$source();
}
