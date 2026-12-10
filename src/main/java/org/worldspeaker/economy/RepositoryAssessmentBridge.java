package org.worldspeaker.economy;

import com.google.gson.stream.JsonReader;
import com.google.gson.stream.JsonToken;
import org.worldspeaker.bootstrap.OfferingConversation.Assessment;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.util.Set;
import java.util.concurrent.TimeUnit;

/** Fixed executable/subcommands, bounded stdin/stdout, no shell and no private error publication. */
public final class RepositoryAssessmentBridge {
    private RepositoryAssessmentBridge() {}
    public static Assessment invoke(String command, String root, String request, boolean verify, long timeoutMs) {
        Process process = null;
        try {
            if (command == null || root == null || !Path.of(command).isAbsolute() || !Path.of(root).isAbsolute() ||
                    request.getBytes(StandardCharsets.UTF_8).length > 32768) return unavailable();
            ProcessBuilder builder = new ProcessBuilder(command, verify ? "repository-check" : "repository-assess", "--root", root)
                    .directory(Path.of(root).toFile()).redirectError(ProcessBuilder.Redirect.DISCARD);
            builder.environment().clear();
            if (System.getenv("PATH") != null) builder.environment().put("PATH", System.getenv("PATH"));
            if (System.getProperty("user.home") != null) builder.environment().put("HOME", System.getProperty("user.home"));
            process = builder.start();
            Process child = process;
            var response = new java.util.concurrent.FutureTask<Assessment>(() -> {
                try (var stdin = child.getOutputStream()) { stdin.write(request.getBytes(StandardCharsets.UTF_8)); }
                byte[] bytes = child.getInputStream().readNBytes(257);
                if (bytes.length > 256 || !child.waitFor(timeoutMs, TimeUnit.MILLISECONDS) || child.exitValue() != 0) return unavailable();
                return decode(new String(bytes, StandardCharsets.US_ASCII));
            });
            Thread.ofVirtual().name("worldspeaker-repository-pipe").start(response);
            return response.get(timeoutMs, TimeUnit.MILLISECONDS);
        } catch (InterruptedException interrupted) { Thread.currentThread().interrupt(); return unavailable(); }
        catch (Exception invalid) { return unavailable(); }
        finally { if (process != null && process.isAlive()) process.destroyForcibly(); }
    }
    public static Assessment decode(String json) {
        try {
            var value = new java.util.HashMap<String, String>();
            try (var reader = new JsonReader(new java.io.StringReader(json))) {
                reader.beginObject();
                while (reader.hasNext()) {
                    String name = reader.nextName();
                    if (!Set.of("status", "context").contains(name) || value.containsKey(name) || reader.peek() != JsonToken.STRING) return unavailable();
                    value.put(name, reader.nextString());
                }
                reader.endObject();
                if (reader.peek() != JsonToken.END_DOCUMENT || value.size() != 2) return unavailable();
            } catch (java.io.IOException malformed) { return unavailable(); }
            Assessment result = new Assessment(value.get("status"), value.get("context"));
            if (!result.status().equals("UNAVAILABLE") && !result.status().equals("STALE") && result.context().isEmpty()) return unavailable();
            return result;
        } catch (RuntimeException invalid) { return unavailable(); }
    }
    public static Assessment unavailable() { return new Assessment("UNAVAILABLE", ""); }
}
