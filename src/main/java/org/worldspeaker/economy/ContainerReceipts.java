package org.worldspeaker.economy;

import com.mojang.serialization.Codec;
import net.fabricmc.fabric.api.attachment.v1.AttachmentRegistry;
import net.fabricmc.fabric.api.attachment.v1.AttachmentType;
import net.minecraft.core.HolderLookup;
import net.minecraft.nbt.NbtIo;
import net.minecraft.resources.Identifier;
import net.minecraft.world.level.block.entity.BaseContainerBlockEntity;
import java.io.ByteArrayOutputStream;
import java.io.DataOutputStream;
import java.io.IOException;
import static org.worldspeaker.economy.ExchangeJournal.*;

/** Server-thread adapter. Persistent Fabric attachment, with no client sync or item transfer. */
public final class ContainerReceipts {
    private ContainerReceipts() {}
    private static final AttachmentType<String> RECEIPT = AttachmentRegistry.createPersistent(
            Identifier.fromNamespaceAndPath("worldspeaker", "exchange_receipt"), Codec.STRING);
    public static void initialize() { /* register before chunks load */ }

    /** Use on a detached prediction or within the authorized effect on the server thread. */
    static void stamp(BaseContainerBlockEntity block, Entry entry, Effect effect) {
        if (entry.plan() != null && entry.stage() != (effect == Effect.PAYMENT ? Stage.PAYMENT_INTENT : Stage.REWARD_INTENT))
            throw new IllegalStateException("No matching intent");
        if (entry.plan() == null && (entry.stage() != Stage.ACCEPTED || block.getLevel() != null))
            throw new IllegalStateException("Only detached predictions may precede intent");
        block.setAttached(RECEIPT, marker(entry, effect));
        block.setChanged();
    }

    /** Includes type, coordinates, contents and attachment. A live snapshot is not a durable receipt.
     * Recovery must read reloaded chunks in the agreed world and revalidate access and topology. */
    static Evidence capture(BaseContainerBlockEntity block, HolderLookup.Provider registries) throws IOException {
        var data = new ByteArrayOutputStream();
        try (var out = new DataOutputStream(data)) {
            NbtIo.write(block.saveWithFullMetadata(registries), out);
        }
        return new Evidence(fingerprint(data.toByteArray()), block.getAttached(RECEIPT));
    }
}
