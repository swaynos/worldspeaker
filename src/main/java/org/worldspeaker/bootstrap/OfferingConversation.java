package org.worldspeaker.bootstrap;

import org.worldspeaker.economy.WorldOfferingRepository;
import org.worldspeaker.economy.ExchangeJournal;
import org.worldspeaker.economy.ExchangeLane;
import org.worldspeaker.economy.OfferingExchange;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.TimeUnit;
import java.util.function.Consumer;

/** Real, deliberately bounded English dialogue, authored and controlled by the server, not an LLM.
 * No text reply from a companion can start/confirm/select a repository. No item effects exist. */
public final class OfferingConversation implements AutoCloseable {
    public static final int MAX_SESSIONS = 32;
    public static final long WINDOW_NANOS = TimeUnit.SECONDS.toNanos(30);
    public enum Turn { BEGIN, LOOK, CONFIRM, CANCEL, CLARIFY, UNRELATED }
    public enum Phase { AWAITING_REPOSITORY, AWAITING_CONFIRMATION, ASSESSING }
    public record Anchor(String conversationId, String replyToMessageId) {}
    public record Context(InteractionIngress.SourceFacts source, Object world, Object owner, Object configuration,
                          long generation, long gateGeneration, long connectionGeneration, String characterId) {
        boolean same(Context b) {
            return b != null && source.playerId().equals(b.source.playerId()) && source.player() == b.source.player() &&
                    source.connection() == b.source.connection() && source.worldId().equals(b.source.worldId()) &&
                    world == b.world && owner == b.owner && configuration == b.configuration &&
                    generation == b.generation && gateGeneration == b.gateGeneration && connectionGeneration == b.connectionGeneration && characterId.equals(b.characterId);
        }
    }
    public record Assessment(String status, String context) {
        public Assessment {
            if (!List.of("VALUED", "OWNER_RULE", "PROHIBITED", "UNRESOLVED", "UNAVAILABLE", "STALE").contains(status) ||
                    context == null || !context.matches("[a-f0-9]{64}|")) throw new IllegalArgumentException("invalid receipt");
        }
    }
    /** Server-thread selection retained only for a separate, explicit exchange turn. */
    public static final class AssessedOffering {
        private final Context context;
        private final WorldOfferingRepository.Snapshot selection;
        private final long revision;
        private final String catalogue;
        private AssessedOffering(Context context, WorldOfferingRepository.Snapshot selection, long revision, String catalogue) {
            this.context=context; this.selection=selection; this.revision=revision; this.catalogue=catalogue;
        }
        public Context context() { return context; }
        public String catalogue() { return catalogue; }
        public WorldOfferingRepository.Snapshot selection() { return selection; }
        public boolean current(Access access, String verifiedCatalogue) {
            return catalogue.equals(verifiedCatalogue) && context.same(access.current(context.source.playerId())) &&
                    selection.matches(access.repository(context));
        }
        public boolean binds(Object identity) { return selection.singleContainer(identity); }
        /** Construct immutable journal input. This does not authorize or execute an exchange. */
        public ExchangeJournal.Terms terms(UUID transaction, long expiresAt, String payment, String reward) {
            UUID player=context.source.playerId();
            return new ExchangeJournal.Terms(transaction,player,selection.id(),revision,expiresAt,
                    context.source.worldId(),context.characterId(),selection.repositoryKey(),selection.assessmentHash(player,revision),
                    catalogue,payment,reward);
        }
    }
    private record Pending(AssessedOffering offering, long opened) {}
    private final Map<UUID, Pending> pending = new HashMap<>();

    /** Single-use server-side handoff, not consent. Never accept a model-supplied selection. */
    public AssessedOffering claim(Context actor, String verifiedCatalogue) {
        if (closed || actor == null || !actor.source.authenticatedPlayer()) return null;
        UUID player = actor.source.playerId();
        Pending candidate = pending.get(player);
        if (candidate == null || !candidate.offering.context.same(actor)) return null;
        pending.remove(player);
        long age = access.now() - candidate.opened;
        return age >= 0 && age < WINDOW_NANOS && candidate.offering.current(access, verifiedCatalogue)
                ? candidate.offering : null;
    }

    public interface Access {
        long now();
        Context current(UUID playerId);
        WorldOfferingRepository.Access repository(Context context);
        /** Bounded asynchronous worker; completion is delivered on this controller's server tick. */
        boolean assess(String request, Consumer<Assessment> completion);
        boolean verify(String context, Consumer<Assessment> completion);
        /** Read-only handoff after successful publication. Never constitutes consent to exchange. */
        default void assessed(AssessedOffering offering) {}
        /** An explicit new assessment retires prior observation/draft context before any container read. */
        default void assessmentStarted(Context actor) {}
        void tick();
        void close();
    }
    @FunctionalInterface public interface Publisher { boolean send(String message); }
    private static final class Session {
        final Context context;
        final String id = UUID.randomUUID().toString();
        long revision;
        long openedAt;
        String answerId;
        Phase phase;
        WorldOfferingRepository.Snapshot selection;
        Session(Context context) { this.context = context; }
    }
    private final Access access;
    private final Map<UUID, Session> sessions = new HashMap<>();
    private boolean closed;
    private final ExchangeLane lane;
    private record Quote(Context actor, OfferingExchange.Agreement agreement, long sent,
                         java.util.function.BiConsumer<OfferingExchange.Agreement, ExchangeJournal.Entry> accepted) {}
    private final Map<UUID, Quote> deciding = new HashMap<>();
    private final Map<UUID, Quote> quotes = new HashMap<>();
    public OfferingConversation(Access access) { this(access, null); }
    public OfferingConversation(Access access, ExchangeLane lane) {
        this.access = java.util.Objects.requireNonNull(access);
        this.lane = lane;
    }

    /** Server-only entry for terms already validated by the policy owner. No model text is executable. */
    public boolean offer(Context actor, String catalogue, String payment, String reward,
                         Publisher publisher, Consumer<OfferingExchange.Agreement> accepted) {
        return offerValidated(actor, catalogue, payment, reward, publisher, (agreement, entry) -> accepted.accept(agreement));
    }
    public boolean offerValidated(Context actor, String catalogue, String payment, String reward,
                         Publisher publisher, java.util.function.BiConsumer<OfferingExchange.Agreement, ExchangeJournal.Entry> accepted) {
        return offerValidated(actor, catalogue, payment, reward, publisher, accepted, null);
    }
    public boolean offerValidated(Context actor, String catalogue, String payment, String reward,
                         Publisher publisher, java.util.function.BiConsumer<OfferingExchange.Agreement, ExchangeJournal.Entry> accepted,
                         AssessedOffering selected) {
        if (closed || lane == null || quotes.size() >= MAX_SESSIONS || actor == null ||
                payment == null || reward == null || payment.length() > 100 || reward.length() > 100) return false;
        long expires = System.currentTimeMillis() + 30000;
        UUID transaction = UUID.randomUUID();
        var agreement = selected == null
                ? OfferingExchange.propose(this, actor, catalogue, transaction, expires, payment, reward)
                : OfferingExchange.propose(selected, actor, access, catalogue, transaction, expires, payment, reward);
        if (agreement == null) return false;
        var t = agreement.terms();
        var proposal = new Quote(actor, agreement, Long.MIN_VALUE, accepted);
        deciding.remove(t.player());
        quotes.put(t.player(), proposal);
        boolean queued = lane.submit(new ExchangeLane.Request(ExchangeLane.Action.PROPOSE,t,t.player(),null,null,null), result -> {
            if (!quotes.remove(t.player(), proposal) || closed || result == null ||
                    result.entry().stage() != ExchangeJournal.Stage.PROPOSED || !actor.same(access.current(t.player())) ||
                    !agreement.current(access,catalogue) || System.currentTimeMillis() >= t.expiresAt()) return;
            String prompt = "From " + t.repository() + " in " + t.world() + ": pay " + t.payment() +
                    "; receive " + t.reward() + ". Use /worldspeaker ask accept exchange " + t.transaction() +
                    " or /worldspeaker ask cancel exchange " + t.transaction();
            if (publisher.send(prompt)) quotes.put(t.player(), new Quote(actor,agreement,access.now(),accepted));
        });
        if (!queued) quotes.remove(t.player(), proposal);
        return queued;
    }
    private static boolean exchangeCommand(String text, String name) {
        return text != null && (text.startsWith(name + ", accept exchange ") || text.startsWith(name + ", cancel exchange "));
    }
    private void decide(Context actor, String text, String name, InteractionIngress.Captured receipt, Publisher publisher) {
        UUID id = actor.source.playerId();
        Quote quote = quotes.get(id);
        if (quote == null || quote.sent == Long.MIN_VALUE || !actor.same(quote.actor) ||
                !actor.source.authenticatedPlayer() || receipt.origin() != InteractionIngress.Origin.COMMAND ||
                receipt.provenance() != InteractionIngress.CaptureProvenance.LIVE_PACKET || receipt.handoffCapacityRejected() ||
                !receipt.receiptMatches(actor.source.connection()) || receipt.capturedAtNanos() < quote.sent ||
                receipt.capturedAtNanos() - quote.sent >= WINDOW_NANOS) return;
        var t = quote.agreement.terms();
        boolean cancel = text.equals(name + ", cancel exchange " + t.transaction());
        if (!cancel && !text.equals(name + ", accept exchange " + t.transaction())) return;
        quotes.remove(id);
        if (!cancel && !quote.agreement.current(access,t.catalogueHash())) return;
        var action = cancel ? ExchangeLane.Action.CANCEL : ExchangeLane.Action.ACCEPT;
        deciding.put(id, quote);
        boolean queued = lane.submit(new ExchangeLane.Request(action,t,id,receipt.eventId(),null,null), result -> {
            if (deciding.get(id) != quote) return;
            if (closed || !actor.same(access.current(id)) || result == null) { deciding.remove(id); return; }
            if (cancel) deciding.remove(id);
            if (cancel && result.entry().stage() == ExchangeJournal.Stage.CANCELLED) {
                publisher.send("Exchange cancelled. Nothing was taken.");
            } else if (!cancel && result.entry().stage() == ExchangeJournal.Stage.ACCEPTED &&
                    receipt.eventId().equals(result.entry().consentEvent())) {
                if (!access.verify(t.catalogueHash(), verified -> {
                    if (!deciding.remove(id,quote)) return;
                    if (!closed && verified.status().equals("VALUED") && System.currentTimeMillis() < t.expiresAt() &&
                            quote.agreement.current(access, verified.context())) quote.accepted.accept(quote.agreement, result.entry());
                })) deciding.remove(id,quote);
            }
        });
        if (!queued) deciding.remove(id,quote);
        if (!queued) publisher.send("Exchange unavailable. No effect was authorized.");
    }

    /** Recognition is explicit whole-turn grammar; never a substring 'trade' trigger or universal NLU claim. */
    public static Turn parse(String text, String displayName, List<String> aliases, boolean addressed) {
        if (text == null || !NaturalAddressParser.isSafeVisibleInput(text) || text.length() > 512) return Turn.UNRELATED;
        String value = NaturalAddressParser.normalize(text).strip().replace('’', '\'');
        if (addressed) {
            java.util.ArrayList<String> names = new java.util.ArrayList<>(aliases);
            names.add(displayName);
            names.sort(java.util.Comparator.comparingInt(String::length).reversed());
            boolean stripped = false;
            for (String name : names) {
                String n = NaturalAddressParser.normalize(name);
                if (value.startsWith(n) && (value.length() == n.length() || ",:! .".indexOf(value.charAt(n.length())) >= 0)) {
                    value = value.substring(n.length()).replaceFirst("^[,:! .]+", "").strip(); stripped = true; break;
                }
            }
            if (!stripped) return Turn.UNRELATED;
        }
        value = value.replaceFirst("[.!?]+$", "").replaceAll("\\s+", " ").strip();
        if (List.of("i have an offering", "i have offering", "i'd like to make an offering", "i would like to make an offering",
                "i want to make an offering", "i want to offer", "i want to trade", "i'd like to trade", "can i make an offering", "can we trade", "i have an offering for you", "i have a trade", "i have something to offer", "i would like to trade").contains(value)) return Turn.BEGIN;
        if (List.of("the chest i'm looking at", "the chest i am looking at", "this chest", "that chest", "this double chest",
                "the barrel i'm looking at", "the barrel i am looking at", "this barrel", "that barrel", "the container i'm looking at").contains(value)) return Turn.LOOK;
        if (List.of("yes", "yes please", "confirm", "i confirm", "all its contents", "consider all its contents").contains(value)) return Turn.CONFIRM;
        if (List.of("cancel", "never mind", "nevermind", "no", "stop").contains(value)) return Turn.CANCEL;
        if (List.of("where", "which chest", "what do you mean", "how", "how do i choose", "that one", "over there", "the chest over there", "the chest by the tree", "my inventory", "my ender chest", "in my hand", "this shulker box").contains(value)) return Turn.CLARIFY;
        return Turn.UNRELATED;
    }
    private Session live(Context context, long capturedAt, long now) {
        if (closed || context == null) return null;
        Session s = sessions.get(context.source.playerId());
        if (s == null) return null;
        if (!s.context.same(context) || !context.same(access.current(context.source.playerId())) ||
                capturedAt - s.openedAt < 0 || capturedAt - s.openedAt >= WINDOW_NANOS ||
                now - s.openedAt < 0 || now - s.openedAt >= WINDOW_NANOS) {
            sessions.remove(context.source.playerId()); return null;
        }
        return s;
    }
    /** An inert recognition anchor, never a grant. Unsupported ambient text invalidates, but is NOT captured. */
    public Anchor contextual(Context context, String text, long capturedAt) {
        Session s = live(context, capturedAt, access.now());
        if (s == null) return null;
        Turn turn = parse(text, "", List.of(), false);
        boolean expected = turn == Turn.CANCEL || turn == Turn.CLARIFY ||
                s.phase == Phase.AWAITING_REPOSITORY && turn == Turn.LOOK ||
                s.phase == Phase.AWAITING_CONFIRMATION && (turn == Turn.CONFIRM || turn == Turn.LOOK);
        if (!expected) { invalidate(context.source.playerId()); return null; }
        return s.answerId == null ? null : new Anchor(s.id, s.answerId);
    }
    public boolean handles(Context context, String text, boolean addressed, String name, List<String> aliases) {
        if (addressed && exchangeCommand(text,name)) return true;
        Turn turn = parse(text, name, aliases, addressed);
        if (addressed && turn == Turn.BEGIN) return true;
        if (context != null && turn == Turn.UNRELATED) { invalidate(context.source.playerId()); return false; }
        return context != null && sessions.containsKey(context.source.playerId());
    }
    public void accept(Context context, String text, boolean addressed, String name, List<String> aliases,
                       InteractionIngress.Captured capture, Publisher publisher) {
        if (closed || context == null || !context.same(access.current(context.source.playerId()))) return;
        long age = access.now() - capture.capturedAtNanos();
        if (age < 0 || age >= WINDOW_NANOS) { invalidate(context.source.playerId()); return; }
        UUID player = context.source.playerId();
        if (addressed && exchangeCommand(text,name)) { decide(context,text,name,capture,publisher); return; }
        Turn turn = parse(text, name, aliases, addressed);
        if (turn == Turn.CANCEL) pending.remove(player);
        Session s = live(context, capture.capturedAtNanos(), access.now());
        if (turn == Turn.BEGIN && addressed) {
            access.assessmentStarted(context);
            invalidate(player);
            if (sessions.size() >= MAX_SESSIONS) { publisher.send("I can't consider another offering right now."); return; }
            s = new Session(context);
            sessions.put(player, s);
            ask(s, Phase.AWAITING_REPOSITORY, "Where is your offering? Look at a chest or barrel and tell me which one. Nothing will be taken.", publisher);
            return;
        }
        if (s == null) { publisher.send("Please start again by asking to make an offering."); return; }
        if (!addressed && (!s.id.equals(capture.conversationId()) || !java.util.Objects.equals(s.answerId, capture.replyToMessageId()))) {
            invalidate(player); return;
        }
        if (turn == Turn.CANCEL || turn == Turn.UNRELATED) {
            invalidate(player);
            publisher.send("I've set that offering aside. Nothing was taken."); return;
        }
        if (s.phase == Phase.ASSESSING) { publisher.send("I'm still considering that offering. Nothing has been taken."); return; }
        if (turn == Turn.LOOK) {
            try { s.selection = WorldOfferingRepository.resolve(access.repository(context)); }
            catch (RuntimeException unavailable) {
                s.selection = null;
                ask(s, Phase.AWAITING_REPOSITORY, "I can't use that repository. Choose an accessible, unlocked chest or barrel with items, and look at it.", publisher); return;
            }
            ask(s, Phase.AWAITING_CONFIRMATION, "This " + s.selection.label() + ", then. May I consider all its contents? Nothing will be taken. Say yes to confirm.", publisher);
            return;
        }
        if (turn == Turn.CONFIRM && s.phase == Phase.AWAITING_CONFIRMATION && s.selection != null) {
            if (!s.selection.matches(access.repository(context))) { changed(s, publisher); return; }
            Session selected = s;
            s.phase = Phase.ASSESSING;
            s.answerId = null; // no unnamed replies while work is in flight
            s.revision++;
            long revision = s.revision;
            if (!publisher.send("I'll consider those contents. Nothing will be taken.")) { invalidate(player); return; }
            boolean queued = access.assess(s.selection.request(player, revision), result -> {
                if (!current(selected, revision)) return;
                if (!selected.selection.matches(access.repository(context))) { changed(selected, publisher); return; }
                if (result.status().equals("STALE")) { changed(selected, publisher); return; }
                if (result.context().isEmpty()) { finish(selected, result.status(), publisher); return; }
                if (!access.verify(result.context(), verified -> {
                    if (!current(selected, revision)) return;
                    if (!selected.selection.matches(access.repository(context)) || !verified.status().equals("VALUED") || !verified.context().equals(result.context())) {
                        changed(selected, publisher); return;
                    }
                    if (finish(selected, result.status(), publisher) &&
                            (result.status().equals("VALUED") || result.status().equals("OWNER_RULE")) &&
                            context.same(access.current(player)) && selected.selection.matches(access.repository(context))) {
                        var offering = new AssessedOffering(context, selected.selection, revision, result.context());
                        if (pending.size() < MAX_SESSIONS) pending.put(player, new Pending(offering, access.now()));
                        access.assessed(offering);
                    }
                })) finish(selected, "UNAVAILABLE", publisher);
            });
            if (!queued) finish(selected, "UNAVAILABLE", publisher);
            return;
        }
        ask(s, s.phase, s.phase == Phase.AWAITING_CONFIRMATION
                ? "May I consider all the contents of that repository? Say yes, cancel, or choose another chest. Nothing will be taken."
                : "Look at a chest or barrel and say: the chest I'm looking at. Nothing will be taken.", publisher);
    }
    private boolean current(Session s, long revision) {
        return sessions.get(s.context.source.playerId()) == s && s.revision == revision &&
                live(s.context, access.now(), access.now()) == s;
    }
    private void ask(Session s, Phase phase, String text, Publisher publisher) {
        s.answerId = null;
        if (!s.context.same(access.current(s.context.source.playerId())) || !publisher.send(text)) { invalidate(s.context.source.playerId()); return; }
        s.phase = phase;
        s.openedAt = access.now();
        s.revision++;
        s.answerId = UUID.randomUUID().toString(); // assigned only AFTER successful server publication
    }
    private void changed(Session s, Publisher publisher) {
        s.selection = null;
        ask(s, Phase.AWAITING_REPOSITORY, "That offering changed or is no longer available. Please choose the repository again. Nothing was taken.", publisher);
    }
    private boolean finish(Session s, String status, Publisher publisher) {
        invalidate(s.context.source.playerId());
        return publisher.send(switch (status) {
            case "VALUED", "OWNER_RULE" -> "I can consider these contents as an offering. This is only an assessment; nothing was taken or promised in return.";
            case "PROHIBITED" -> "I can't accept those contents as an offering. Nothing was taken.";
            case "UNRESOLVED" -> "I can't judge all those contents, so I haven't approved the offering. Nothing was taken.";
            default -> "I can't assess that offering right now. Nothing was taken.";
        });
    }
    /** Cancellation is bound to the authenticated actor/actual viewer, never a claimed UUID alone. */
    public void invalidateSource(InteractionIngress.SourceFacts source) {
        if (source == null || !source.authenticatedPlayer()) return;
        Quote inFlight = deciding.get(source.playerId());
        if (inFlight != null && inFlight.actor.source.connection() == source.connection() &&
                inFlight.actor.source.player() == source.player()) deciding.remove(source.playerId());
        Quote quote = quotes.get(source.playerId());
        if (quote != null && quote.actor.source.connection() == source.connection() &&
                quote.actor.source.player() == source.player()) quotes.remove(source.playerId());
        Pending candidate = pending.get(source.playerId());
        if (candidate != null && candidate.offering.context.source.player() == source.player() &&
                candidate.offering.context.source.connection() == source.connection()) pending.remove(source.playerId());
        Session s = sessions.get(source.playerId());
        if (s != null && s.context.source.player() == source.player() &&
                s.context.source.connection() == source.connection()) sessions.remove(source.playerId());
    }
    /** Called after another publication attempt, not request admission. UNKNOWN is ambiguous: fail closed.
     * Own offering prompts do not call this observer; ask() arms only after their successful delivery. */
    public void otherPublication(InteractionIngress.SourceFacts viewer, FirstReplyScheduler.PublicationResult result) {
        if (result != FirstReplyScheduler.PublicationResult.DEFINITELY_UNSENT) invalidateSource(viewer);
    }
    public void invalidate(UUID player) { deciding.remove(player); quotes.remove(player); pending.remove(player); sessions.remove(player); }
    public void tick() {
        if (closed) return;
        access.tick();
        deciding.values().removeIf(q -> System.currentTimeMillis() >= q.agreement.terms().expiresAt());
        quotes.values().removeIf(q -> System.currentTimeMillis() >= q.agreement.terms().expiresAt());
        pending.values().removeIf(p -> access.now() - p.opened >= WINDOW_NANOS);
        for (Session s : List.copyOf(sessions.values())) live(s.context, access.now(), access.now());
    }
    @Override public void close() { closed = true; deciding.clear(); quotes.clear(); pending.clear(); sessions.clear(); access.close(); }
}
