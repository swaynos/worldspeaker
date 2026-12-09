package org.worldspeaker.economy;

import net.minecraft.server.MinecraftServer;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import java.io.IOException;
import java.nio.file.Path;
import java.time.Duration;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;

/** Optional, private startup integration. It performs no work on a game tick. */
public final class EconomyStartup {
    private static final Logger LOGGER = LoggerFactory.getLogger("Worldspeaker");
    private static final String ROOT_PROPERTY = "worldspeaker.economy.root";
    private static final String COMMAND_PROPERTY = "worldspeaker.economy.command";
    private static final Duration COMMAND_TIMEOUT = Duration.ofMinutes(3);
    private static final AtomicReference<StartupRun> ACTIVE = new AtomicReference<>();

    private EconomyStartup() {}

    public static void start(MinecraftServer server) {
        String configuredRoot = System.getProperty(ROOT_PROPERTY);
        if (configuredRoot == null || configuredRoot.isBlank()) return;

        final Path root;
        try {
            root = Path.of(configuredRoot).toAbsolutePath().normalize();
            if (root.getParent() == null) {
                LOGGER.warn("WS-ECONOMY-STARTUP-FAILED: invalid_root");
                return;
            }
        } catch (RuntimeException invalidRoot) {
            LOGGER.warn("WS-ECONOMY-STARTUP-FAILED: invalid_root");
            return;
        }

        String configuredCommand = System.getProperty(COMMAND_PROPERTY);
        String command = configuredCommand == null || configuredCommand.isBlank()
                ? null : configuredCommand;
        StartupRun run = null;
        try {
            run = new StartupRun(server, root, command);
            StartupRun previous = ACTIVE.getAndSet(run);
            if (previous != null) previous.cancel();
            Thread worker = new Thread(run, "worldspeaker-economy-startup");
            worker.setDaemon(true);
            run.worker = worker;
            worker.start();
        } catch (RuntimeException startupFailure) {
            if (run != null) {
                run.cancel();
                ACTIVE.compareAndSet(run, null);
            }
            LOGGER.warn("WS-ECONOMY-STARTUP-FAILED: worker_start");
        }
    }

    public static void stop(MinecraftServer server) {
        StartupRun run = ACTIVE.get();
        if (run != null && run.server == server && ACTIVE.compareAndSet(run, null)) run.cancel();
    }

    private static final class StartupRun implements Runnable {
        private final MinecraftServer server;
        private final Path root;
        private final String command;
        private volatile boolean cancelled;
        private volatile Thread worker;
        private volatile Process process;

        private StartupRun(MinecraftServer server, Path root, String command) {
            this.server = server;
            this.root = root;
            this.command = command;
        }

        @Override
        public void run() {
            try {
                EconomySnapshot snapshot = EconomySnapshotDiscovery.discover(server);
                if (cancelled || ACTIVE.get() != this) return;
                EconomySnapshotWriter.write(root, snapshot);
                if (cancelled || ACTIVE.get() != this) return;
                if (command == null) {
                    LOGGER.info("WS-ECONOMY-SNAPSHOT-WRITTEN");
                    return;
                }
                runBuildCommand();
            } catch (InterruptedException interrupted) {
                destroyProcess();
                Thread.currentThread().interrupt();
            } catch (Exception | LinkageError failure) {
                if (!cancelled && ACTIVE.get() == this) {
                    LOGGER.warn("WS-ECONOMY-STARTUP-FAILED: {}", failureCode(failure));
                }
            } finally {
                ACTIVE.compareAndSet(this, null);
            }
        }

        private void runBuildCommand() throws IOException, InterruptedException {
            ProcessBuilder builder = new ProcessBuilder(command, "build", "--root", root.toString())
                    .directory(root.toFile())
                    .redirectOutput(ProcessBuilder.Redirect.DISCARD)
                    .redirectError(ProcessBuilder.Redirect.DISCARD);
            // The operator executable receives no player or server data, and there is no shell.
            builder.environment().clear();
            String path = System.getenv("PATH");
            if (path != null && !path.isBlank()) builder.environment().put("PATH", path);
            String home = System.getProperty("user.home");
            if (home != null && !home.isBlank()) builder.environment().put("HOME", home);

            Process launched = builder.start();
            process = launched;
            if (cancelled) {
                launched.destroyForcibly();
                return;
            }
            boolean finished = launched.waitFor(COMMAND_TIMEOUT.toMillis(), TimeUnit.MILLISECONDS);
            if (!finished) {
                launched.destroyForcibly();
                throw new StartupFailure("command_timeout");
            }
            if (cancelled || ACTIVE.get() != this) return;
            if (launched.exitValue() == 0) {
                LOGGER.info("WS-ECONOMY-BUILD-COMPLETED");
            } else {
                LOGGER.warn("WS-ECONOMY-STARTUP-FAILED: command_exit");
            }
        }

        private void cancel() {
            cancelled = true;
            destroyProcess();
            Thread currentWorker = worker;
            if (currentWorker != null) currentWorker.interrupt();
        }

        private void destroyProcess() {
            Process currentProcess = process;
            if (currentProcess != null) currentProcess.destroyForcibly();
        }

        private static String failureCode(Throwable failure) {
            return failure instanceof StartupFailure startup ? startup.code : "snapshot_or_discovery";
        }
    }

    private static final class StartupFailure extends IOException {
        private final String code;

        private StartupFailure(String code) {
            this.code = code;
        }
    }
}
