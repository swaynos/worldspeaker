package org.worldspeaker.economy;

import java.nio.file.Path;
import java.time.Clock;
import java.util.*;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.TimeUnit;
import java.util.function.Consumer;
import static org.worldspeaker.economy.ExchangeJournal.*;

/** One journal owner per server epoch. The worker never receives game objects or callbacks. */
public final class ExchangeLane implements AutoCloseable {
    public enum Status { OPENING, READY, RECOVERY_REQUIRED, FAILED, CLOSED }
    public enum Action { PROPOSE, ACCEPT, CANCEL, PAYMENT, REWARD, RECONCILE }
    public record Request(Action action, Terms terms, UUID actor, UUID event, Plan plan, State state) {}
    public record Result(Entry entry, OfferingExchange.Permit permit, Finding finding) {}
    private record Job(UUID id, Request request) {}
    private record Reply(UUID id, Result result) {}
    private static final class Worker implements Runnable {
        final String directory;
        final ArrayBlockingQueue<Job> jobs = new ArrayBlockingQueue<>(32);
        final ArrayBlockingQueue<Reply> replies = new ArrayBlockingQueue<>(32);
        volatile Status status = Status.OPENING;
        volatile boolean stopped;
        volatile List<Entry> recovery = List.of();
        Worker(String directory) { this.directory = directory; }
        public void run() {
            try (var journal = new ExchangeJournal(Path.of(directory), Clock.systemUTC())) {
                recovery = journal.recovery();
                status = recovery.isEmpty() ? Status.READY : Status.RECOVERY_REQUIRED;
                // A persisted PAID entry alone is insufficient after a restart. Require a
                // matching observation in this epoch, then recheck both images at reservation.
                Terms verifiedPayment = null;
                while (!stopped) {
                    Job job = jobs.poll(100, TimeUnit.MILLISECONDS);
                    if (job == null || stopped) continue;
                    Result result = null;
                    try {
                        Request r = job.request;
                        Terms t = r.terms;
                        if (!t.player().equals(r.actor)) throw new IllegalArgumentException();
                        if (status == Status.RECOVERY_REQUIRED && r.action != Action.RECONCILE &&
                                !(r.action == Action.REWARD && t.equals(verifiedPayment)))
                            throw new IllegalStateException();
                        OfferingExchange.Permit permit = null;
                        Finding finding = null;
                        switch (r.action) {
                            case PROPOSE -> journal.propose(t);
                            case ACCEPT -> journal.accept(t, r.actor, r.event, Consent.EXCHANGE);
                            case CANCEL -> journal.cancel(t, r.actor);
                            case PAYMENT, REWARD -> {
                                if (journal.recovery().stream().anyMatch(e -> !e.terms().equals(t)))
                                    throw new IllegalStateException();
                                if (r.action == Action.REWARD && !t.equals(verifiedPayment) &&
                                        journal.get(t.transaction()).stage() == Stage.PAID)
                                    throw new IllegalStateException();
                                verifiedPayment = null;
                                permit = OfferingExchange.reserve(journal, t, r.actor,
                                        r.action == Action.PAYMENT ? Effect.PAYMENT : Effect.REWARD, r.plan, r.state);
                            }
                            case RECONCILE -> {
                                verifiedPayment = null;
                                finding = journal.reconcile(t, r.state);
                                if (finding == Finding.PAYMENT_VERIFIED && journal.get(t.transaction()).stage() == Stage.PAID)
                                    verifiedPayment = t;
                            }
                        }
                        result = new Result(journal.get(t.transaction()), permit, finding);
                    } catch (IllegalArgumentException | IllegalStateException refused) {
                        // No authority on stale, conflicting, duplicate or expired input.
                    }
                    recovery = journal.recovery();
                    if (status == Status.RECOVERY_REQUIRED && recovery.isEmpty()) status = Status.READY;
                    if (!stopped) replies.add(new Reply(job.id, result));
                }
            } catch (Exception failed) { status = Status.FAILED; }
        }
    }
    private final Worker worker;
    private final Map<UUID, Consumer<Result>> callbacks = new HashMap<>();
    public ExchangeLane(String directory) {
        worker = new Worker(directory);
        Thread.ofPlatform().daemon().name("worldspeaker-exchange-journal").start(worker);
    }
    public Status status() { return worker.stopped ? Status.CLOSED : worker.status; }
    public List<Entry> recovery() { return worker.recovery; }
    public boolean submit(Request request, Consumer<Result> callback) {
        if ((status() != Status.READY && !(status() == Status.RECOVERY_REQUIRED &&
                (request.action == Action.RECONCILE || request.action == Action.REWARD)))
                || callbacks.size() >= 32) return false;
        UUID id = UUID.randomUUID();
        if (!worker.jobs.offer(new Job(id, request))) return false;
        callbacks.put(id, callback);
        return true;
    }
    public void tick() {
        if (status() == Status.FAILED) { callbacks.clear(); return; }
        for (int i=0; i<4 && !worker.stopped; i++) {
            Reply reply = worker.replies.poll();
            if (reply == null) break;
            var callback = callbacks.remove(reply.id);
            if (callback != null) callback.accept(reply.result);
        }
    }
    public void close() {
        worker.stopped = true;
        callbacks.clear();
        worker.jobs.clear();
    }
}
