package org.worldspeaker.economy;

import java.io.IOException;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicBoolean;
import net.minecraft.core.HolderLookup;
import net.minecraft.world.level.block.entity.BaseContainerBlockEntity;
import org.worldspeaker.bootstrap.OfferingConversation;
import static org.worldspeaker.economy.ExchangeJournal.*;

/** Boundary between the server thread and the journal worker. No inventory or model access.
 * The caller supplies validated effects and a separately authorized reward destination. */
public final class OfferingExchange {
    private OfferingExchange() {}

    public static final class Agreement {
        private final Terms terms;
        private final OfferingConversation.AssessedOffering selection;
        private Agreement(Terms terms, OfferingConversation.AssessedOffering selection) {
            this.terms = terms;
            this.selection = selection;
        }
        public Terms terms() { return terms; }
        public boolean current(OfferingConversation.Access access, String catalogue) {
            return selection.current(access, catalogue);
        }
        boolean current(OfferingConversation.Access access, Object source, String catalogue) {
            return selection.binds(source) && selection.current(access, catalogue);
        }
    }

    public static Agreement propose(OfferingConversation conversation, OfferingConversation.Context actor,
                                String catalogue, UUID transaction, long expires, String payment, String reward) {
        var selected = conversation.claim(actor, catalogue);
        return selected == null ? null : new Agreement(selected.terms(transaction, expires, payment, reward), selected);
    }

    public static Agreement propose(OfferingConversation.AssessedOffering selected, OfferingConversation.Context actor,
                             OfferingConversation.Access access, String catalogue, UUID transaction,
                             long expires, String payment, String reward) {
        return selected != null && selected.context().equals(actor) && selected.current(access, catalogue)
                ? new Agreement(selected.terms(transaction, expires, payment, reward), selected) : null;
    }

    /** Worker only. Replayed intent requests never manufacture another effect permit. */
    static Permit reserve(ExchangeJournal journal, Terms terms, UUID actor, Effect effect,
                          Plan plan, State observed) throws IOException {
        boolean issued = switch (effect) {
            case PAYMENT -> journal.beginPayment(terms, actor, plan, observed);
            case REWARD -> journal.beginReward(terms, actor, observed);
        };
        return issued ? new Permit(journal.get(terms.transaction()), effect) : null;
    }

    static State capture(BaseContainerBlockEntity source, BaseContainerBlockEntity destination,
                         HolderLookup.Provider registry) throws IOException {
        if (source == destination) throw new IllegalArgumentException("Overlapping containers");
        return new State(ContainerReceipts.capture(source, registry), ContainerReceipts.capture(destination, registry));
    }

    static final class Permit {
        private final Entry intent;
        private final Effect effect;
        private final AtomicBoolean used = new AtomicBoolean();
        private Permit(Entry intent, Effect effect) { this.intent = intent; this.effect = effect; }

        /** Server thread after rechecking access to both containers. A mismatch leaves the intent
         * pending. Only reconciliation from reloaded world records can confirm persistence. */
        boolean pay(Agreement agreement, OfferingConversation.Access access, String catalogue,
                    BaseContainerBlockEntity source, BaseContainerBlockEntity destination,
                    HolderLookup.Provider registry, java.util.function.BooleanSupplier authorized, Runnable action) throws IOException {
            return effect == Effect.PAYMENT && apply(agreement.terms, catalogue, source, destination, registry,
                    () -> agreement.current(access, source, catalogue) && authorized.getAsBoolean(), action);
        }

        boolean reward(Terms agreed, String catalogue, BaseContainerBlockEntity source,
                       BaseContainerBlockEntity destination, HolderLookup.Provider registry,
                       java.util.function.BooleanSupplier authorized, Runnable action) throws IOException {
            return effect == Effect.REWARD && apply(agreed, catalogue, source, destination, registry, authorized, action);
        }

        private boolean apply(Terms agreed, String catalogue, BaseContainerBlockEntity source,
                      BaseContainerBlockEntity destination, HolderLookup.Provider registry,
                      java.util.function.BooleanSupplier authorized, Runnable effectAction) throws IOException {
            if (!used.compareAndSet(false, true) || !intent.terms().equals(agreed) ||
                    !agreed.catalogueHash().equals(catalogue) || !authorized.getAsBoolean()) return false;
            boolean payment = effect == Effect.PAYMENT;
            if (payment && System.currentTimeMillis() >= agreed.expiresAt()) return false;
            State before = capture(source, destination, registry);
            Plan plan = intent.plan();
            if (!before.source().hash().equals(payment ? plan.payment().before() : plan.payment().after()) ||
                    !before.destination().hash().equals(plan.reward().before())) return false;
            effectAction.run();
            ContainerReceipts.stamp(payment ? source : destination, intent, effect);
            State after = capture(source, destination, registry);
            if (!after.source().hash().equals(plan.payment().after()) ||
                    !after.destination().hash().equals(payment ? plan.reward().before() : plan.reward().after()))
                throw new IllegalStateException("Unexpected world result; reconcile before proceeding");
            return true;
        }
    }
}
