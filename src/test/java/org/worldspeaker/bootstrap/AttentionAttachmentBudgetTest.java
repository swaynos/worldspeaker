package org.worldspeaker.bootstrap;

import com.google.gson.JsonObject;
import java.nio.charset.StandardCharsets;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import static org.junit.jupiter.api.Assertions.*;

/** Pure frame-factory tests; no world, player, server, client or provider is started. */
class AttentionAttachmentBudgetTest {
    @Test void exactUtf8FrameBudgetIncludesEveryFieldAddedByTheFactory() {
        var frame=new JsonObject();frame.addProperty("text","");
        int overhead=frame.toString().getBytes(StandardCharsets.UTF_8).length;
        frame.addProperty("text","x".repeat(16384-overhead));
        assertDoesNotThrow(()->AttentionAttachment.prepare(null,UUID.randomUUID(),0,(events,status)->frame));
        frame.addProperty("text","x".repeat(16385-overhead));
        assertThrows(IllegalArgumentException.class,()->AttentionAttachment.prepare(null,UUID.randomUUID(),0,(events,status)->frame));
    }
    @Test void optionalObservationCannotBypassTheBudgetCheckedBeforeItWasAttached() {
        assertThrows(IllegalArgumentException.class,()->AttentionAttachment.prepare(null,UUID.randomUUID(),0,(events,status)->{
            var frame=new JsonObject();frame.addProperty("primary","x".repeat(14000));
            var observation=new JsonObject();observation.addProperty("utf8","水".repeat(1000));
            frame.add("offering",observation);return frame;
        }));
    }
}
