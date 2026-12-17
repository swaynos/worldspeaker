package org.worldspeaker.integration;

import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import java.nio.charset.StandardCharsets;
import java.util.HashSet;
import java.util.Set;
import org.worldspeaker.runtime.GameLoopMailbox;

/** Strict read-only dispatch snapshot. It never authorizes selection, consent or effects. */
public final class OfferingObservation {
    public static final int MAX_BYTES = 4096;
    private static final Set<String> FIELDS = Set.of("schemaVersion","playerId","dimension","selectionId","catalogue","asOf","items");
    private OfferingObservation() {}
    public static void validate(JsonElement value, String player, String dimension) {
        try {
            if (value == null || !value.isJsonObject() || value.toString().getBytes(StandardCharsets.UTF_8).length > MAX_BYTES) throw invalid();
            JsonObject o=value.getAsJsonObject();var fields=new HashSet<>(FIELDS);
            if (o.has("review")) fields.add("review");
            exact(o,fields);
            if (!o.get("schemaVersion").isJsonPrimitive() || !o.getAsJsonPrimitive("schemaVersion").isNumber() ||
                    o.get("schemaVersion").getAsBigDecimal().compareTo(java.math.BigDecimal.ONE)!=0 ||
                    !text(o,"playerId").equals(player) || !text(o,"dimension").equals(dimension) ||
                    !text(o,"playerId").matches("[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}") ||
                    !text(o,"selectionId").matches("[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}") ||
                    !text(o,"catalogue").matches("[a-f0-9]{64}") || !text(o,"asOf").equals("request_dispatch") ||
                    !o.get("items").isJsonArray() || o.getAsJsonArray("items").isEmpty() || o.getAsJsonArray("items").size()>54) throw invalid();
            var seen=new HashSet<String>();
            for (var item:o.getAsJsonArray("items")) {
                if (!item.isJsonObject()) throw invalid();
                var row=item.getAsJsonObject();exact(row,Set.of("id","count","modified"));
                if (!id(text(row,"id")) || !count(text(row,"count")) || !row.get("modified").isJsonPrimitive() ||
                        !row.getAsJsonPrimitive("modified").isBoolean() || !seen.add(text(row,"id")+":"+row.get("modified"))) throw invalid();
            }
            if (o.has("review")) {
                var review=o.getAsJsonObject("review");var rf=new HashSet<>(Set.of("draft","outcome"));
                if (review.has("minimumPaymentCount")) rf.add("minimumPaymentCount");exact(review,rf);
                var draft=review.getAsJsonObject("draft");exact(draft,Set.of("intent","payment","paymentCount","reward","rewardCount"));
                new GameLoopMailbox.NegotiationDraft(text(draft,"intent"),text(draft,"payment"),text(draft,"paymentCount"),text(draft,"reward"),text(draft,"rewardCount"));
                String outcome=text(review,"outcome");
                if (!Set.of("APPROVED","INSUFFICIENT","PROHIBITED","UNRESOLVED").contains(outcome)) throw invalid();
                if (review.has("minimumPaymentCount") &&
                        (!Set.of("APPROVED","INSUFFICIENT").contains(outcome) || !count(text(review,"minimumPaymentCount")))) throw invalid();
            }
        } catch (RuntimeException malformed) { throw invalid(); }
    }
    private static boolean id(String s) { return s.length()<=96 && s.matches("[a-z0-9_.-]+:[a-z0-9_./-]+"); }
    private static boolean count(String s) { return s.matches("[1-9][0-9]{0,8}"); }
    private static String text(JsonObject o,String key) {
        var v=o.get(key);if (v==null || !v.isJsonPrimitive() || !v.getAsJsonPrimitive().isString()) throw invalid();return v.getAsString();
    }
    private static void exact(JsonObject o,Set<String> fields) { if (o==null || !o.keySet().equals(fields)) throw invalid(); }
    private static IllegalArgumentException invalid() { return new IllegalArgumentException("Invalid read-only offering observation"); }
}
