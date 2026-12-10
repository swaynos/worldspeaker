package org.worldspeaker.economy;

import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.util.Set;
import java.util.concurrent.TimeUnit;

/** Fixed operator executable, fixed subcommand, stdin data only; never invokes a shell. */
public final class PlayerAssessmentBridge {
    private static final Set<String> TOKENS = Set.of("VALUED", "OWNER_RULE", "PROHIBITED", "UNRESOLVED", "UNAVAILABLE");
    private PlayerAssessmentBridge() {}

    public static String assess(String request) {
        String command = System.getProperty("worldspeaker.economy.command");
        String root = System.getProperty("worldspeaker.economy.root");
        if (command == null || root == null) return "UNAVAILABLE";
        return invoke(command, root, request, 8000);
    }

    static String invoke(String command, String root, String request, long timeoutMs) {
        Process process = null;
        try {
            if (request.getBytes(StandardCharsets.UTF_8).length > 32768 ||
                    !Path.of(command).isAbsolute() || !Path.of(root).isAbsolute()) return "UNAVAILABLE";
            ProcessBuilder builder = new ProcessBuilder(command, "player-assess", "--root", root)
                    .directory(Path.of(root).toFile()).redirectError(ProcessBuilder.Redirect.DISCARD);
            builder.environment().clear();
            String path = System.getenv("PATH");
            if (path != null) builder.environment().put("PATH", path);
            String home = System.getProperty("user.home");
            if (home != null) builder.environment().put("HOME", home);
            process = builder.start();
            Process child = process;
            var response = new java.util.concurrent.FutureTask<String>(() -> {
                try (var stdin = child.getOutputStream()) { stdin.write(request.getBytes(StandardCharsets.UTF_8)); }
                byte[] bytes = child.getInputStream().readNBytes(65);
                if (bytes.length > 64 || !child.waitFor(timeoutMs, TimeUnit.MILLISECONDS) || child.exitValue() != 0)
                    return "UNAVAILABLE";
                return decode(new String(bytes, StandardCharsets.US_ASCII));
            });
            Thread.ofVirtual().name("worldspeaker-assessment-pipe").start(response);
            return response.get(timeoutMs, TimeUnit.MILLISECONDS);
        } catch (InterruptedException interrupted) {
            Thread.currentThread().interrupt();
            return "UNAVAILABLE";
        } catch (Exception failure) {
            return "UNAVAILABLE";
        } finally {
            if (process != null && process.isAlive()) process.destroyForcibly();
        }
    }

    static String decode(String output) {
        return output.endsWith("\n") && TOKENS.contains(output.substring(0, output.length() - 1))
                ? output.substring(0, output.length() - 1) : "UNAVAILABLE";
    }

    public static String message(String token, String side) {
        String conclusion = switch (token) {
            case "VALUED" -> "permitted and resolved by the active server catalogue";
            case "OWNER_RULE" -> "permitted and resolved with an owner-authored preference";
            case "PROHIBITED" -> "refused: prohibited item, including supported nested contents";
            case "UNRESOLVED" -> "unresolved: unknown item or unsupported variant; no approval";
            default -> "unavailable; no approval";
        };
        return "Server assessment (" + (side.equals("reward") ? "reward" : "offering") + "): " + conclusion +
                ". Read-only, not character negotiation; no items or world changes.";
    }
}
