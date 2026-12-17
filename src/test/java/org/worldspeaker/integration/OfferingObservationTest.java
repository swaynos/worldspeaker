package org.worldspeaker.integration;

import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import java.nio.file.Files;
import java.nio.file.Path;
import org.junit.jupiter.api.Test;
import org.worldspeaker.compat.ConfiguredBinding;
import static org.junit.jupiter.api.Assertions.*;

class OfferingObservationTest {
    private JsonObject fixture(String name) throws Exception {
        return JsonParser.parseString(Files.readString(Path.of("compatibility/"+name))).getAsJsonObject();
    }
    @Test void modifiedFactsAndReviewRejectMalformedCountsLeaksDuplicatesAndOversizePayloads() throws Exception {
        var base=fixture("offering-observation-v1-fixture.json");
        String player=base.get("playerId").getAsString(), dimension=base.get("dimension").getAsString();
        for(String patch:java.util.List.of("{\"count\":16}","{\"count\":\"0\"}","{\"count\":\"01\"}",
                "{\"modified\":\"false\"}","{\"id\":\"minecraft:iron_ingot\\n\"}","{\"name\":\"private text\"}",
                "{\"price\":\"1\"}","{\"contents\":[]}")) {
            var observation=base.deepCopy();var row=observation.getAsJsonArray("items").get(0).getAsJsonObject();
            JsonParser.parseString(patch).getAsJsonObject().entrySet().forEach(e->row.add(e.getKey(),e.getValue()));
            assertThrows(IllegalArgumentException.class,()->OfferingObservation.validate(observation,player,dimension),patch);
        }
        for(String patch:java.util.List.of("{\"outcome\":\"EXECUTED\"}","{\"consent\":true}",
                "{\"minimumPaymentCount\":16}","{\"minimumPaymentCount\":\"0\"}","{\"minimumPaymentCount\":\"016\"}",
                "{\"outcome\":\"PROHIBITED\",\"minimumPaymentCount\":\"16\"}")) {
            var observation=base.deepCopy();var review=observation.getAsJsonObject("review");
            JsonParser.parseString(patch).getAsJsonObject().entrySet().forEach(e->review.add(e.getKey(),e.getValue()));
            assertThrows(IllegalArgumentException.class,()->OfferingObservation.validate(observation,player,dimension),patch);
        }
        var duplicate=base.deepCopy();duplicate.getAsJsonArray("items").add(duplicate.getAsJsonArray("items").get(0).deepCopy());
        assertThrows(IllegalArgumentException.class,()->OfferingObservation.validate(duplicate,player,dimension));
        var oversized=base.deepCopy();var items=new com.google.gson.JsonArray();
        for(int i=0;i<54;i++) { var row=new JsonObject();row.addProperty("id","minecraft:"+"x".repeat(80)+i);
            row.addProperty("count","1");row.addProperty("modified",false);items.add(row); }
        oversized.add("items",items);
        assertThrows(IllegalArgumentException.class,()->OfferingObservation.validate(oversized,player,dimension));
        var unreviewed=base.deepCopy();unreviewed.remove("review");
        assertDoesNotThrow(()->OfferingObservation.validate(unreviewed,player,dimension));
    }
    @Test void onlyExplicitRequesterScopedReadOnlyOfferingFactsCanCrossTheWire() throws Exception {
        var request=fixture("dialogue-v5-fixtures.json").getAsJsonObject("request");
        var offering=fixture("offering-observation-v1-fixture.json");request.add("offering",offering);
        var binding=new ConfiguredBinding("fixture-server","fixture-world","fixture-character","fixture-agent");
        String player=offering.get("playerId").getAsString();
        assertDoesNotThrow(()->DialogueEnvelope.validateRequest(request,player,binding));
        request.addProperty("sky","clear_bright");
        assertDoesNotThrow(()->DialogueEnvelope.validateRequest(request,player,binding));
        for(String field:java.util.List.of("consent","coordinates","inventory","prices")) {
            offering.addProperty(field,"forged");
            assertThrows(IllegalArgumentException.class,()->DialogueEnvelope.validateRequest(request,player,binding));
            offering.remove(field);
        }
        offering.addProperty("playerId","00000000-0000-4000-8000-000000000006");
        assertThrows(IllegalArgumentException.class,()->DialogueEnvelope.validateRequest(request,player,binding));
    }
}
