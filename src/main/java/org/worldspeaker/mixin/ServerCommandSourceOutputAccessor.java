package org.worldspeaker.mixin;

import net.minecraft.commands.CommandSource;
import net.minecraft.commands.CommandSourceStack;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.gen.Accessor;

/** Narrow server-only access to the original output retained by vanilla-derived command sources. */
@Mixin(CommandSourceStack.class)
public interface ServerCommandSourceOutputAccessor {
    @Accessor("source")
    CommandSource worldspeaker$getCommandOutput();
}
