package org.worldspeaker.economy;

import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.util.concurrent.TimeUnit;

/** Polls a private local operator. Static worker holds data only; adoption occurs on the server tick. */
final class ExchangeEconomyPoller implements AutoCloseable {
    private record Refresh(ExchangeEconomy.Snapshot snapshot, long observed) {}
    private static final class Worker implements Runnable {
        final String command, root;
        volatile boolean closed;
        volatile Refresh latest;
        Worker(String command, String root) { this.command = command; this.root = root; }
        @Override public void run() {
            while (!closed) {
                ExchangeEconomy.Snapshot result = read(command, root, 8000);
                if (closed) return;
                latest = new Refresh(result, System.nanoTime());
                try { Thread.sleep(1000); }
                catch (InterruptedException interrupted) { return; }
            }
        }
    }
    private final Worker worker;
    private final Thread thread;
    private final ExchangeEconomy authority = new ExchangeEconomy(TimeUnit.SECONDS.toNanos(5));
    private Refresh consumed;
    ExchangeEconomyPoller(String command, String root) {
        worker = new Worker(command, root);
        thread = Thread.ofPlatform().daemon().name("worldspeaker-economic-authority").start(worker);
    }
    void tick() {
        Refresh next = worker.latest;
        if (worker.closed || next == null || next == consumed) return;
        consumed = next;
        authority.adopt(next.snapshot(), next.observed(), System.nanoTime());
    }
    ExchangeEconomy.Snapshot current() { return worker.closed ? null : authority.current(System.nanoTime()); }
    boolean authorizes(ExchangeEconomy.Snapshot proof) {
        return !worker.closed && authority.authorizes(proof, System.nanoTime());
    }
    @Override public void close() { worker.closed = true; thread.interrupt(); }

    static ExchangeEconomy.Snapshot read(String command, String root, long timeoutMs) {
        Process process = null;
        try {
            if (command == null || root == null || timeoutMs < 1 ||
                    !Path.of(command).isAbsolute() || !Path.of(root).isAbsolute()) return null;
            ProcessBuilder builder = new ProcessBuilder(command, "exchange-manifest", "--root", root)
                    .directory(Path.of(root).toFile()).redirectError(ProcessBuilder.Redirect.DISCARD);
            builder.environment().clear();
            if (System.getenv("PATH") != null) builder.environment().put("PATH", System.getenv("PATH"));
            if (System.getProperty("user.home") != null) builder.environment().put("HOME", System.getProperty("user.home"));
            process = builder.start();
            Process child = process;
            var response = new java.util.concurrent.FutureTask<ExchangeEconomy.Snapshot>(() -> {
                child.getOutputStream().close();
                byte[] bytes = child.getInputStream().readNBytes(2 * 1024 * 1024 + 1);
                if (bytes.length > 2 * 1024 * 1024 || !child.waitFor(timeoutMs, TimeUnit.MILLISECONDS) || child.exitValue() != 0)
                    return null;
                return ExchangeEconomy.decode(new String(bytes, StandardCharsets.UTF_8));
            });
            Thread.ofVirtual().name("worldspeaker-economic-manifest-pipe").start(response);
            return response.get(timeoutMs, TimeUnit.MILLISECONDS);
        } catch (InterruptedException interrupted) {
            Thread.currentThread().interrupt();
            return null;
        } catch (Exception invalid) {
            return null;
        } finally {
            if (process != null && process.isAlive()) process.destroyForcibly();
        }
    }
}
