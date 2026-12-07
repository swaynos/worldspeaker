package org.worldspeaker.compat;

/** Immutable startup policy. Text is literal operator configuration, not model output. */
public record ProgressPolicy(boolean enabled, String message, String queuedMessage, String contextBlockedMessage,
                             int firstDelaySeconds, int repeatIntervalSeconds, int maxNotices) {
    public ProgressPolicy {
        if (!validMessage(message) || !validMessage(queuedMessage) || !validMessage(contextBlockedMessage) ||
                firstDelaySeconds < 1 || firstDelaySeconds > 30 ||
                repeatIntervalSeconds < 1 || repeatIntervalSeconds > 30 || maxNotices < 0 || maxNotices > 3) {
            throw new IllegalArgumentException("server.progress must be a bounded progress policy");
        }
    }

    private static boolean validMessage(String text) {
        return text != null && org.worldspeaker.bootstrap.ProtocolText.isSafePublicText(text) &&
                CompanionConfig.isValidAcknowledgementTemplateForStartup(text);
    }

    public static ProgressPolicy defaults() {
        return new ProgressPolicy(true,
                "Your request has been forwarded and I am still waiting for a complete answer.",
                "I am still waiting to start your request.",
                "I am holding this request until earlier conversation context is preserved.", 10, 10, 3);
    }

    public long firstDelayNanos() { return java.util.concurrent.TimeUnit.SECONDS.toNanos(firstDelaySeconds); }
    public long repeatIntervalNanos() { return java.util.concurrent.TimeUnit.SECONDS.toNanos(repeatIntervalSeconds); }
}
