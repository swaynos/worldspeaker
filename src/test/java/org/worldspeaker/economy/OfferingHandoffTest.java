package org.worldspeaker.economy;

import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.worldspeaker.bootstrap.OfferingConversation;
import static org.junit.jupiter.api.Assertions.*;

class OfferingHandoffTest {
    @ParameterizedTest @ValueSource(strings={"current","changed","expired","invalidated","catalogue","closed","locked"})
    void assessmentCanBeClaimedOnceOnlyWhileCurrent(String mode) {
        var f = new OfferingFixture();
        f.selected();
        f.follow("yes");
        f.controller.tick();
        f.controller.tick();
        String hash = f.result.context();
        switch (mode) {
            case "changed" -> f.repo.slots.get(f.repo.p).getFirst().grow(1);
            case "expired" -> f.now += OfferingConversation.WINDOW_NANOS;
            case "invalidated" -> f.controller.invalidateSource(f.context.source());
            case "catalogue" -> hash = "0".repeat(64);
            case "closed" -> f.controller.close();
            case "locked" -> f.repo.flags(true,true,false,false,"chest");
        }
        assertEquals(mode.equals("current"), f.controller.claim(f.context,hash) != null);
        assertNull(f.controller.claim(f.context,f.result.context()));
    }
}
