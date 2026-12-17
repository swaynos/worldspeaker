package org.worldspeaker.economy;

import java.io.IOException;
import java.util.Objects;
import java.util.function.BooleanSupplier;
import java.util.function.Consumer;
import net.minecraft.core.HolderLookup;
import net.minecraft.world.level.block.entity.BaseContainerBlockEntity;
import org.worldspeaker.bootstrap.OfferingConversation;
import static org.worldspeaker.economy.ExchangeJournal.*;
import static org.worldspeaker.economy.ExchangeLane.Action;

/** Server-thread only. The journal worker never owns a container or a game callback. */
final class ExchangeCoordinator {
    record Containers(BaseContainerBlockEntity source, BaseContainerBlockEntity destination,
                      HolderLookup.Provider registry) {
        State capture() throws IOException { return OfferingExchange.capture(source, destination, registry); }
    }
    /** Trusted server adapter, never constructed from dialogue. Authorization must recheck
     * both exact block identities, permissions, capacity and the current policy at use. */
    interface World {
        Containers resolve(Terms terms);
        boolean authorized(Terms terms, Containers pair, Effect effect);
        Plan predict(Entry acceptance, Containers pair) throws IOException;
        void apply(Terms terms, Containers pair, Effect effect);
        // Schedule a persisted read, never a live snapshot. Deliver on the server thread.
        void readDurable(Entry intent, Consumer<State> completed);
        void report(Terms terms, Outcome outcome);
    }
    enum Outcome { REFUSED, RECOVERY_REQUIRED, COMPLETED }
    private final ExchangeLane lane;
    private final World world;
    private final Thread owner = Thread.currentThread();
    private Entry active;

    ExchangeCoordinator(ExchangeLane lane, World world) {
        this.lane = Objects.requireNonNull(lane);
        this.world = Objects.requireNonNull(world);
    }
    private boolean live() {
        if (owner != Thread.currentThread()) throw new IllegalStateException("Not the server thread");
        return lane.status() == ExchangeLane.Status.READY || lane.status() == ExchangeLane.Status.RECOVERY_REQUIRED;
    }
    boolean offer(OfferingConversation dialogue, OfferingConversation.Access access, OfferingConversation.Context actor,
                  String catalogue, String payment, String reward, OfferingConversation.Publisher publisher) {
        return offer(dialogue,access,actor,catalogue,payment,reward,publisher,t -> true);
    }
    boolean offer(OfferingConversation dialogue, OfferingConversation.Access access, OfferingConversation.Context actor,
                  String catalogue, String payment, String reward, OfferingConversation.Publisher publisher,
                  java.util.function.Predicate<Terms> bind) {
        return offer(dialogue, access, actor, catalogue, payment, reward, publisher, bind, null);
    }
    boolean offer(OfferingConversation dialogue, OfferingConversation.Access access, OfferingConversation.Context actor,
                  String catalogue, String payment, String reward, OfferingConversation.Publisher publisher,
                  java.util.function.Predicate<Terms> bind, OfferingConversation.AssessedOffering selected) {
        return live() && active == null && lane.recovery().isEmpty() && lane.status() == ExchangeLane.Status.READY &&
                dialogue.offerValidated(actor, catalogue, payment, reward, publisher, (agreement, entry) -> {
                    if (!live() || active != null || !lane.recovery().isEmpty() || entry.stage() != Stage.ACCEPTED ||
                            !entry.terms().equals(agreement.terms()) || entry.consentEvent() == null || !bind.test(entry.terms())) {
                        world.report(entry.terms(), Outcome.REFUSED);
                        return;
                    }
                    active = entry;
                    reserve(entry, agreement, access);
                }, selected);
    }
    // The caller may request reconciliation, never provide a purported payment receipt.
    boolean busy() { return active != null; }
    boolean recover() {
        if (!live() || active != null || lane.recovery().size() != 1) return false;
        observe(lane.recovery().getFirst());
        return true;
    }
    private void finish(Outcome result) {
        Terms terms = active.terms();
        active = null;
        world.report(terms, result);
    }
    private void observe(Entry intent) {
        active = intent;
        try {
            world.readDurable(intent, new Consumer<>() {
                private boolean consumed;
                public void accept(State disk) {
                    if (!live() || consumed || active != intent) return;
                    consumed = true;
                    Terms t = intent.terms();
                    if (disk == null || !lane.submit(new ExchangeLane.Request(Action.RECONCILE, t, t.player(), null, null, disk), result -> {
                        if (!live() || active != intent) return;
                        if (result != null && result.finding() == Finding.REWARD_VERIFIED && result.entry().stage() == Stage.COMPLETED) {
                            finish(Outcome.COMPLETED);
                        } else if (result != null && result.finding() == Finding.PAYMENT_VERIFIED && result.entry().stage() == Stage.PAID) {
                            active = result.entry();
                            reserve(active, null, null);
                        } else finish(Outcome.RECOVERY_REQUIRED);
                    })) finish(Outcome.RECOVERY_REQUIRED);
                }
            });
        } catch (RuntimeException failure) {
            if (active == intent) finish(Outcome.RECOVERY_REQUIRED);
        }
    }
    private void reserve(Entry entry, OfferingExchange.Agreement agreement, OfferingConversation.Access access) {
        Terms t = entry.terms();
        boolean payment = entry.stage() == Stage.ACCEPTED;
        Effect effect = payment ? Effect.PAYMENT : Effect.REWARD;
        Outcome blocked = payment ? Outcome.REFUSED : Outcome.RECOVERY_REQUIRED;
        try {
            Containers pair = world.resolve(t);
            BooleanSupplier allowed = () -> live() && active == entry && world.authorized(t, pair, effect);
            if (pair == null || !allowed.getAsBoolean() || (payment && !agreement.current(access, pair.source(), t.catalogueHash()))) {
                finish(blocked);
                return;
            }
            State before = pair.capture();
            Plan plan = payment ? Objects.requireNonNull(world.predict(entry, pair)) : entry.plan();
            var request = new ExchangeLane.Request(payment ? Action.PAYMENT : Action.REWARD, t, t.player(), null, plan, before);
            if (!lane.submit(request, result -> {
                if (!live() || active != entry) return;
                if (result == null || result.permit() == null) {
                    finish(lane.recovery().isEmpty() ? blocked : Outcome.RECOVERY_REQUIRED);
                    return;
                }
                Runnable action = () -> world.apply(t, pair, effect);
                boolean changed;
                try {
                    changed = payment ? result.permit().pay(agreement, access, t.catalogueHash(), pair.source(),
                            pair.destination(), pair.registry(), allowed, action) :
                            result.permit().reward(t, t.catalogueHash(), pair.source(), pair.destination(), pair.registry(), allowed, action);
                } catch (IOException | RuntimeException unknown) { changed = false; }
                if (changed) observe(result.entry());
                else finish(Outcome.RECOVERY_REQUIRED);
            })) finish(blocked);
        } catch (IOException | RuntimeException failure) {
            if (active == entry) finish(blocked);
        }
    }
}
