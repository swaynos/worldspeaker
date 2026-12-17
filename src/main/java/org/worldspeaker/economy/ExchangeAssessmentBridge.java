package org.worldspeaker.economy;

import com.google.gson.stream.JsonReader;
import com.google.gson.stream.JsonToken;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.util.Set;
import java.util.concurrent.TimeUnit;

/** Worker-only assessment of exact proposed effects. A result is not consent or a world-effect permit. */
public final class ExchangeAssessmentBridge {
    private static final Set<String> STATUSES = Set.of(
            "APPROVED", "INSUFFICIENT", "PROHIBITED", "UNRESOLVED", "STALE", "UNAVAILABLE");
    public record Result(String status, String context) {
        public Result {
            if (!STATUSES.contains(status) || context == null || !context.matches("[a-f0-9]{64}|") ||
                    (!Set.of("STALE", "UNAVAILABLE").contains(status) && context.isEmpty()))
                throw new IllegalArgumentException("Invalid economic result");
        }
        public boolean approves(String expected) {
            return status.equals("APPROVED") && !context.isEmpty() && context.equals(expected);
        }
    }
    private ExchangeAssessmentBridge() {}
    public static Result unavailable() { return new Result("UNAVAILABLE", ""); }

    public static Result invoke(String command, String root, String request, long timeoutMs) {
        Process process = null;
        try {
            if (command == null || root == null || request == null || timeoutMs < 1 ||
                    !Path.of(command).isAbsolute() || !Path.of(root).isAbsolute() ||
                    request.getBytes(StandardCharsets.UTF_8).length > 32768) return unavailable();
            ProcessBuilder builder = new ProcessBuilder(command, "exchange-assess", "--root", root)
                    .directory(Path.of(root).toFile()).redirectError(ProcessBuilder.Redirect.DISCARD);
            builder.environment().clear();
            if (System.getenv("PATH") != null) builder.environment().put("PATH", System.getenv("PATH"));
            if (System.getProperty("user.home") != null) builder.environment().put("HOME", System.getProperty("user.home"));
            process = builder.start();
            Process child = process;
            var response = new java.util.concurrent.FutureTask<Result>(() -> {
                try (var stdin = child.getOutputStream()) { stdin.write(request.getBytes(StandardCharsets.UTF_8)); }
                byte[] bytes = child.getInputStream().readNBytes(257);
                if (bytes.length > 256 || !child.waitFor(timeoutMs, TimeUnit.MILLISECONDS) || child.exitValue() != 0)
                    return unavailable();
                return decode(new String(bytes, StandardCharsets.US_ASCII));
            });
            Thread.ofVirtual().name("worldspeaker-exchange-assessment-pipe").start(response);
            return response.get(timeoutMs, TimeUnit.MILLISECONDS);
        } catch (InterruptedException interrupted) {
            Thread.currentThread().interrupt();
            return unavailable();
        } catch (Exception invalid) {
            return unavailable();
        } finally {
            if (process != null && process.isAlive()) process.destroyForcibly();
        }
    }

    static Result decode(String json) {
        try {
            var fields = new java.util.HashMap<String, String>();
            try (var reader = new JsonReader(new java.io.StringReader(json))) {
                reader.beginObject();
                while (reader.hasNext()) {
                    String name = reader.nextName();
                    if (!Set.of("status", "context").contains(name) || fields.containsKey(name) ||
                            reader.peek() != JsonToken.STRING) return unavailable();
                    fields.put(name, reader.nextString());
                }
                reader.endObject();
                if (reader.peek() != JsonToken.END_DOCUMENT || fields.size() != 2) return unavailable();
            }
            return new Result(fields.get("status"), fields.get("context"));
        } catch (java.io.IOException | RuntimeException malformed) {
            return unavailable();
        }
    }
}
