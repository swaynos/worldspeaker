package org.worldspeaker.economy;

import java.util.HashMap;
import java.util.Map;
import java.util.UUID;
import net.minecraft.server.MinecraftServer;
import org.worldspeaker.bootstrap.InteractionIngress;
import org.worldspeaker.bootstrap.OfferingConversation;
import static org.worldspeaker.economy.ExchangeJournal.*;
import static org.worldspeaker.economy.MinecraftExchangeWorld.*;

/** Per-epoch owner. A journal entry is an obligation, never a transfer grant. */
public final class ServerExchanges implements AutoCloseable {
    interface Policy {
        // Resolve only independently authorized, exact terms; never parse a model reply.
        Grant resolve(Terms terms, OfferingConversation.Context actor);
        boolean allows(Grant grant, Effect effect);
        void report(Terms terms, ExchangeCoordinator.Outcome outcome);
        default void receive(OfferingConversation.Context actor, org.worldspeaker.runtime.GameLoopMailbox.NegotiationDraft draft, UUID observedSelection) {}
        default com.google.gson.JsonObject observe(OfferingConversation.Context actor) { return null; }
        default String economicStatus() { return "Economy unavailable"; }
        default void invalidate(UUID player) {}
        default void tick() {}
        default void close() {}
    }
    private final MinecraftServer server;
    private final ExchangeLane lane;
    private final OfferingConversation.Access access;
    private final OfferingConversation dialogue;
    private final Policy policy;
    private final MinecraftExchangeWorld world;
    private final ExchangeCoordinator coordinator;
    private final Map<UUID, Grant> grants = new HashMap<>();
    // Nonbinding dialogue only. Never populate grants, consent, or the journal from a draft.
    private record Draft(OfferingConversation.Context actor, org.worldspeaker.runtime.GameLoopMailbox.TerminalFrame frame,
                         long received) {}
    private final Map<UUID,Draft> drafts = new HashMap<>();
    public com.google.gson.JsonObject observe(InteractionIngress.SourceFacts source) {
        if (closed || !server.isSameThread() || policy==null || source==null || !source.authenticatedPlayer()) return null;
        var actor=access.current(source.playerId());
        if (actor==null || actor.source().connection()!=source.connection() || actor.source().player()!=source.player() ||
                !actor.source().worldId().equals(source.worldId())) return null;
        return policy.observe(actor);
    }
    public void receive(InteractionIngress.SourceFacts source, org.worldspeaker.runtime.GameLoopMailbox.TerminalFrame frame, UUID observedSelection) {
        if (closed || !server.isSameThread() || frame.draft()==null || !source.authenticatedPlayer() ||
                !source.playerId().toString().equals(frame.audiencePlayerId())) return;
        var actor=access.current(source.playerId());
        if (actor==null || actor.source().connection()!=source.connection() || actor.source().player()!=source.player() ||
                !actor.source().worldId().equals(source.worldId()) || !actor.characterId().equals(frame.characterId()) ||
                actor.generation()!=frame.serviceGeneration()) return;
        if (drafts.size()<OfferingConversation.MAX_SESSIONS || drafts.containsKey(source.playerId()))
            drafts.put(source.playerId(),new Draft(actor,frame,access.now()));
        if (policy != null) policy.receive(actor, frame.draft(), observedSelection);
    }
    private boolean closed;
    private boolean startupChecked;

    public ServerExchanges(MinecraftServer server, ExchangeLane lane, MinecraftOfferingAccess access,
                           OfferingConversation dialogue) {
        this(server, lane, access, dialogue, Boolean.getBoolean("worldspeaker.exchange.enabled")
                ? new ProductionExchangePolicy(server, lane, access) : null);
        if (policy instanceof ProductionExchangePolicy production) {
            access.onAssessed(production::assessed,production::assessmentStarted);
        }
    }
    ServerExchanges(MinecraftServer server, ExchangeLane lane, OfferingConversation.Access access,
                    OfferingConversation dialogue, Policy policy) {
        this.server=server;
        this.lane=lane;
        this.access=access;
        this.dialogue=dialogue;
        this.policy=policy;
        world=new MinecraftExchangeWorld(server,access,new Authority() {
            public Grant lookup(Terms terms) {
                if (closed || policy==null) return null;
                Grant bound=grants.get(terms.player());
                return bound!=null && bound.terms().equals(terms) ? bound : null;
            }
            public boolean transferAllowed(Grant grant, Effect effect) {
                return lookup(grant.terms())==grant && policy.allows(grant,effect);
            }
            public void report(Terms terms, ExchangeCoordinator.Outcome outcome) {
                grants.computeIfPresent(terms.player(),(id,g)->g.terms().equals(terms)?null:g);
                if (!closed && policy!=null) policy.report(terms,outcome);
            }
        });
        coordinator=new ExchangeCoordinator(lane,world);
        if (policy instanceof ProductionExchangePolicy production) production.connect((prepared,publisher) ->
                coordinator.offer(dialogue,access,prepared.selected().context(),prepared.authority().context(),
                        prepared.paymentText(),prepared.rewardText(),publisher,this::bind,prepared.selected()));
    }
    private boolean bind(Terms t) {
        if (closed || policy==null || !server.isSameThread()) return false;
        var actor=access.current(t.player());
        if (actor==null || !actor.source().authenticatedPlayer()) return false;
        var g=policy.resolve(t,actor);
        return g!=null && t.equals(g.terms()) && actor.equals(g.actor()) && grants.putIfAbsent(t.player(),g)==null;
    }
    boolean offer(OfferingConversation.Context actor, String catalogue, String payment, String reward,
                  OfferingConversation.Publisher publisher) {
        if (closed || policy==null || !server.isSameThread() || !actor.equals(access.current(actor.source().playerId()))) return false;
        return coordinator.offer(dialogue,access,actor,catalogue,payment,reward,publisher,this::bind);
    }
    boolean recover() {
        if (closed || !server.isSameThread() || lane.recovery().size()!=1) return false;
        return recover(lane.recovery().getFirst().terms().transaction());
    }
    private boolean recover(UUID id) {
        if (closed || !server.isSameThread() || coordinator.busy()) return false;
        Entry entry = outstanding(lane.recovery(), id);
        if (entry == null) return false;
        Terms terms = entry.terms();
        try {
            if (!bind(terms)) return false;
            try {
                return world.matchesRecovery(entry) && coordinator.recover();
            } finally {
                if (!coordinator.busy()) grants.remove(terms.player());
            }
        } catch (java.io.IOException | RuntimeException unavailable) {
            return false;
        }
    }
    static Entry outstanding(java.util.List<Entry> entries, UUID id) {
        if (entries.size() != 1) return null;
        Entry entry = entries.getFirst();
        return entry.needsRecovery() && entry.terms().transaction().equals(id) &&
                entry.plan() != null && entry.consentEvent() != null ? entry : null;
    }
    public String obligations(UUID reconcile) {
        if (closed || !server.isSameThread()) return "Unavailable";
        if (reconcile != null) return recover(reconcile) ? "Reconciliation requested; inspect status again" : "Reconciliation refused";
        var entries = lane.recovery();
        String status = "Journal " + lane.status() + "; outstanding=" + entries.size() + "; busy=" + coordinator.busy();
        status += " | "+(policy==null?"Economy disabled":policy.economicStatus());
        for (Entry entry : entries.stream().limit(10).toList())
            status += " | " + entry.terms().transaction() + " " + entry.stage();
        return status;
    }
    public void tick() {
        if (closed || !server.isSameThread()) return;
        if (policy != null) policy.tick();
        drafts.entrySet().removeIf(e->access.now()-e.getValue().received()>=OfferingConversation.WINDOW_NANOS ||
                !e.getValue().actor().equals(access.current(e.getKey())));
        grants.entrySet().removeIf(e->!e.getValue().actor().equals(access.current(e.getKey())));
        if (!startupChecked && lane.status()!=ExchangeLane.Status.OPENING) {
            startupChecked=true;
            if (lane.status()==ExchangeLane.Status.RECOVERY_REQUIRED) recover();
        }
        world.tick();
    }
    public void invalidate(UUID player) {
        drafts.remove(player); grants.remove(player);
        if (policy != null) policy.invalidate(player);
    }
    public void invalidateSource(InteractionIngress.SourceFacts source) {
        if (source==null || !source.authenticatedPlayer()) return;
        var draft=drafts.get(source.playerId());
        if (draft!=null && draft.actor().source().connection()==source.connection() &&
                draft.actor().source().player()==source.player()) drafts.remove(source.playerId());
        var grant=grants.get(source.playerId());
        if (grant==null) return;
        var owner=grant.actor().source();
        if (source.connection()==owner.connection() && source.player()==owner.player()) invalidate(source.playerId());
    }
    public void close() {
        closed=true; drafts.clear(); grants.clear();
        if (policy != null) policy.close();
    }
}
