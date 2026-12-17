package org.worldspeaker.economy;

import java.util.HashMap;
import java.util.Map;
import java.util.UUID;
import net.minecraft.network.chat.Component;
import net.minecraft.server.MinecraftServer;
import net.minecraft.server.level.ServerPlayer;
import org.worldspeaker.bootstrap.OfferingConversation;
import org.worldspeaker.bootstrap.VanillaDialogue;
import org.worldspeaker.compat.CompanionConfig;
import org.worldspeaker.runtime.GameLoopMailbox.NegotiationDraft;
import static org.worldspeaker.economy.ExchangeJournal.*;
import static org.worldspeaker.economy.MinecraftExchangeWorld.*;

/** Opt-in production adapter. Only Minecraft creates grants; dialogue remains nonbinding. */
final class ProductionExchangePolicy implements ServerExchanges.Policy {
    @FunctionalInterface interface Proposal {
        boolean offer(ItemExchangePlan.Prepared prepared, OfferingConversation.Publisher publisher);
    }
    private final MinecraftServer server;
    private final ExchangeLane lane;
    private final OfferingConversation.Access access;
    private final ExchangeEconomyPoller economy;
    private final OfferingDialogueContext dialogueContext;
    private final Map<UUID,ItemExchangePlan.Prepared> proposed = new HashMap<>();
    private final Map<UUID,ExchangeEconomy.Proof> proofs = new HashMap<>();
    private final java.util.Set<UUID> recovering = new java.util.HashSet<>();
    private Proposal proposal;
    private boolean closed;
    ProductionExchangePolicy(MinecraftServer server, ExchangeLane lane, OfferingConversation.Access access) {
        this.server=server; this.lane=lane; this.access=access;
        dialogueContext=new OfferingDialogueContext(access);
        economy=new ExchangeEconomyPoller(System.getProperty("worldspeaker.economy.command"),
                System.getProperty("worldspeaker.economy.root"));
    }
    void connect(Proposal proposal) {
        if (this.proposal!=null || closed) throw new IllegalStateException("Policy already attached");
        this.proposal=proposal;
    }
    private boolean live() { return !closed && server.isSameThread(); }
    void assessmentStarted(OfferingConversation.Context actor) {
        if (live() && actor!=null && actor.source().authenticatedPlayer() && actor.equals(access.current(actor.source().playerId())))
            invalidate(actor.source().playerId());
    }
    void assessed(OfferingConversation.AssessedOffering offering) {
        if (!live() || !offering.context().equals(access.current(offering.context().source().playerId()))) return;
        dialogueContext.assessed(offering,economy.current());
    }
    @Override public com.google.gson.JsonObject observe(OfferingConversation.Context actor) {
        return live() ? dialogueContext.observe(actor,economy.current()) : null;
    }
    @Override public void receive(OfferingConversation.Context actor, NegotiationDraft draft, UUID observedSelection) {
        if (!live() || proposal==null || !actor.equals(access.current(actor.source().playerId()))) return;
        var proof=economy.current();
        var selected=dialogueContext.review(actor,observedSelection,draft,proof);
        if (selected==null) {
            publish(actor,"Please ask me to consider an offering in an accessible chest or barrel first. Nothing has been taken.");
            return;
        }
        ItemExchangePlan.Prepared prepared;
        try { prepared=ItemExchangePlan.prepare(selected,actor,access,draft,proof); }
        catch (RuntimeException refused) { prepared=null; }
        if (prepared==null) {
            publish(actor,"Those terms cannot be offered as an exchange. Check the offering, permitted items and an accessible reward chest or barrel immediately beside it. Nothing has been taken.");
            return;
        }
        proposed.put(actor.source().playerId(),prepared);
        if (!proposal.offer(prepared,text->publish(actor,text))) {
            proposed.remove(actor.source().playerId(),prepared);
            publish(actor,"I cannot issue an agreement right now. Nothing has been taken.");
        }
    }
    @Override public Grant resolve(Terms terms, OfferingConversation.Context actor) {
        if (!live() || !actor.equals(access.current(terms.player()))) return null;
        var proof=economy.current();
        if (proof==null || !proof.context().equals(terms.catalogueHash())) return null;
        var prepared=proposed.get(terms.player());
        Grant grant=prepared!=null && economy.authorizes(prepared.authority()) ? prepared.bind(terms,actor,access,proof) : null;
        if (grant==null) {
            var entry=ServerExchanges.outstanding(lane.recovery(),terms.transaction());
            if (entry==null || !entry.terms().equals(terms)) return null;
            grant=ItemExchangePlan.recover(terms,actor,access,proof.snapshot());
            if (grant==null) return null;
            recovering.add(terms.transaction());
        }
        proofs.put(terms.transaction(),proof);
        return grant;
    }
    @Override public boolean allows(Grant grant, Effect effect) {
        return live() && !(effect==Effect.PAYMENT && recovering.contains(grant.terms().transaction())) &&
                economy.authorizes(proofs.get(grant.terms().transaction()));
    }
    @Override public void report(Terms terms, ExchangeCoordinator.Outcome outcome) {
        proofs.remove(terms.transaction()); recovering.remove(terms.transaction());
        var prepared=proposed.get(terms.player());
        if (prepared!=null && prepared.paymentText().equals(terms.payment()) && prepared.rewardText().equals(terms.reward()))
            proposed.remove(terms.player(),prepared);
        var actor=access.current(terms.player());
        if (actor!=null) publish(actor,switch(outcome) {
            case COMPLETED -> "Our exchange is complete. The agreed tribute was taken and your reward is in the agreed container.";
            case REFUSED -> "That agreement is no longer valid. No payment was authorized; please negotiate again.";
            case RECOVERY_REQUIRED -> "I cannot yet confirm this exchange. Its record has been preserved for investigation: "+terms.transaction();
        });
    }
    private boolean publish(OfferingConversation.Context actor,String text) {
        if (!live() || !actor.equals(access.current(actor.source().playerId())) ||
                !(actor.source().player() instanceof ServerPlayer player) ||
                !(actor.configuration() instanceof CompanionConfig config)) return false;
        String line=VanillaDialogue.renderCharacterLine(config.characterDisplayName(),text,config.characterChatStyle());
        if (line.isEmpty()) return false;
        player.sendSystemMessage(Component.literal(line));
        return true;
    }
    @Override public String economicStatus() {
        if (!live()) return "Economy unavailable";
        var status=economy.status();
        return "Economy "+status.state()+"; adopted="+(status.context()==null?"none":status.context())+
                "; lease="+status.generation();
    }
    @Override public void invalidate(UUID player) {
        dialogueContext.invalidate(player); proposed.remove(player);
    }
    @Override public void tick() {
        if (!live()) return;
        economy.tick();
        dialogueContext.tick(economy.current());
        proposed.entrySet().removeIf(e->!economy.authorizes(e.getValue().authority()) ||
                !e.getValue().selected().context().equals(access.current(e.getKey())));
    }
    @Override public void close() {
        closed=true; economy.close(); dialogueContext.close(); proposed.clear(); proofs.clear(); recovering.clear();
    }
}
