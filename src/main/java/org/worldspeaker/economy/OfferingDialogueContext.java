package org.worldspeaker.economy;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import java.math.BigInteger;
import java.util.HashMap;
import java.util.Map;
import java.util.TreeMap;
import java.util.UUID;
import java.util.concurrent.TimeUnit;
import net.minecraft.core.component.DataComponents;
import net.minecraft.core.registries.BuiltInRegistries;
import net.minecraft.world.item.Items;
import org.worldspeaker.bootstrap.OfferingConversation;
import org.worldspeaker.integration.OfferingObservation;
import org.worldspeaker.runtime.GameLoopMailbox.NegotiationDraft;

/** Server-thread-only, read-only negotiation context. No inventory, consent, grant or effect API. */
final class OfferingDialogueContext implements AutoCloseable {
    // Retains the existing selection lifetime; this is not a player-agreement expiry policy.
    static final long LIFETIME_NANOS=TimeUnit.MINUTES.toNanos(5);
    private record Selected(OfferingConversation.AssessedOffering offering,long received,JsonObject review,ExchangeEconomy.Proof authority) {}
    private final Thread owner=Thread.currentThread();
    private final OfferingConversation.Access access;
    private final Map<UUID,Selected> selections=new HashMap<>();
    private boolean closed;
    OfferingDialogueContext(OfferingConversation.Access access) { this.access=access; }
    private void owner() { if (Thread.currentThread()!=owner) throw new IllegalStateException("Server thread required"); }
    void assessed(OfferingConversation.AssessedOffering offering,ExchangeEconomy.Proof proof) {
        owner();
        if (closed || offering==null || proof==null || !offering.catalogue().equals(proof.context()) || !offering.context().source().authenticatedPlayer() ||
                !offering.context().equals(access.current(offering.context().source().playerId()))) return;
        UUID id=offering.context().source().playerId();
        if (selections.size()<OfferingConversation.MAX_SESSIONS || selections.containsKey(id))
            selections.put(id,new Selected(offering,access.now(),null,proof));
    }
    private boolean fresh(Selected selected,OfferingConversation.Context actor,ExchangeEconomy.Proof proof) {
        if (closed || selected==null || actor==null || proof==null || !actor.source().authenticatedPlayer()) return false;
        long age=access.now()-selected.received();
        return age>=0 && age<LIFETIME_NANOS && selected.authority()==proof && selected.offering().context().equals(actor) &&
                actor.equals(access.current(actor.source().playerId())) && selected.offering().catalogue().equals(proof.context());
    }
    private Selected current(OfferingConversation.Context actor,ExchangeEconomy.Proof proof) {
        owner();if (actor==null) return null;
        UUID id=actor.source().playerId();var selected=selections.get(id);
        if (!fresh(selected,actor,proof) || !selected.offering().current(access,proof.context())) {
            selections.remove(id);return null;
        }
        return selected;
    }
    OfferingConversation.AssessedOffering review(OfferingConversation.Context actor,UUID observedSelection,
                                                 NegotiationDraft draft,ExchangeEconomy.Proof proof) {
        var selected=current(actor,proof);
        if (selected==null || observedSelection==null || draft==null || !selected.offering().selection().id().equals(observedSelection)) return null;
        selections.put(actor.source().playerId(),new Selected(selected.offering(),selected.received(),economicReview(draft,proof.snapshot()),proof));
        return selected.offering();
    }
    JsonObject observe(OfferingConversation.Context actor,ExchangeEconomy.Proof proof) {
        var selected=current(actor,proof);if (selected==null) return null;
        try {
            var o=new JsonObject();o.addProperty("schemaVersion",1);o.addProperty("playerId",actor.source().playerId().toString());
            o.addProperty("dimension",actor.source().worldId());o.addProperty("selectionId",selected.offering().selection().id().toString());
            o.addProperty("catalogue",proof.context());o.addProperty("asOf","request_dispatch");
            var grouped=new TreeMap<String,JsonObject>();
            for (var item:selected.offering().selection().items()) {
                if (item.isEmpty()) continue;
                String id=BuiltInRegistries.ITEM.getKey(item.getItem()).toString();
                boolean modified=!item.getComponentsPatch().isEmpty() || item.is(Items.SPAWNER) ||
                        item.has(DataComponents.BLOCK_ENTITY_DATA) || item.has(DataComponents.CONTAINER) || item.has(DataComponents.BUNDLE_CONTENTS);
                String key=id+":"+modified;var row=grouped.get(key);
                int count=Math.addExact(item.getCount(),row==null?0:Integer.parseInt(row.get("count").getAsString()));
                if (count<1 || count>999999999) return null;
                if (row==null) { row=new JsonObject();row.addProperty("id",id);row.addProperty("modified",modified);grouped.put(key,row); }
                row.addProperty("count",Integer.toString(count));
            }
            var items=new JsonArray();grouped.values().forEach(items::add);o.add("items",items);
            if (selected.review()!=null) o.add("review",selected.review().deepCopy());
            OfferingObservation.validate(o,actor.source().playerId().toString(),actor.source().worldId());return o;
        } catch (RuntimeException unavailable) { return null; }
    }
    static JsonObject economicReview(NegotiationDraft draft,ExchangeEconomy.Snapshot proof) {
        var result=new JsonObject();var d=new JsonObject();d.addProperty("intent",draft.intent());d.addProperty("payment",draft.payment());
        d.addProperty("paymentCount",draft.paymentCount());d.addProperty("reward",draft.reward());d.addProperty("rewardCount",draft.rewardCount());result.add("draft",d);
        var outcome=ExchangeEconomy.Outcome.UNRESOLVED;
        try {
            outcome=proof.assess(java.util.List.of(new ExchangeEconomy.Amount(draft.payment(),Integer.parseInt(draft.paymentCount()))),
                    java.util.List.of(new ExchangeEconomy.Amount(draft.reward(),Integer.parseInt(draft.rewardCount()))));
            if (outcome==ExchangeEconomy.Outcome.APPROVED || outcome==ExchangeEconomy.Outcome.INSUFFICIENT) {
                var pay=proof.values().get(draft.payment()).value();var reward=proof.values().get(draft.reward()).value();
                BigInteger numerator=reward.numerator().multiply(new BigInteger(draft.rewardCount())).multiply(pay.denominator());
                BigInteger denominator=reward.denominator().multiply(pay.numerator());
                BigInteger minimum=numerator.add(denominator).subtract(BigInteger.ONE).divide(denominator);
                if (minimum.signum()>0 && minimum.compareTo(BigInteger.valueOf(999999999))<=0)
                    result.addProperty("minimumPaymentCount",minimum.toString());
            }
        } catch (RuntimeException unavailable) { outcome=ExchangeEconomy.Outcome.UNRESOLVED;result.remove("minimumPaymentCount"); }
        result.addProperty("outcome",outcome.name());return result;
    }
    void tick(ExchangeEconomy.Proof proof) {
        owner();selections.entrySet().removeIf(e->!fresh(e.getValue(),access.current(e.getKey()),proof));
    }
    void invalidate(UUID id) { owner();selections.remove(id); }
    public void close() { owner();closed=true;selections.clear(); }
}
