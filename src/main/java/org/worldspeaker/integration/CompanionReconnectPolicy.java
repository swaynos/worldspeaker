package org.worldspeaker.integration;

import java.net.ProtocolException;
import java.net.http.WebSocketHandshakeException;
import java.nio.channels.UnresolvedAddressException;
import java.security.cert.CertificateException;
import javax.net.ssl.SSLHandshakeException;

/** Pure retry classification: authority failures never become repeated connection attempts. */
final class CompanionReconnectPolicy {
    private static final long[] DELAYS_MS = {1000, 2000, 4000, 8000, 16000, 32000, 60000};

    record Failure(boolean retryable, String reason) {}

    static int advance(int current) {
        return current >= DELAYS_MS.length - 1 ? DELAYS_MS.length - 1 : current + 1;
    }

    static long delayMillis(int step) {
        if (step < 0) throw new IllegalArgumentException("Negative retry step");
        return DELAYS_MS[Math.min(step, DELAYS_MS.length - 1)];
    }

    static Failure failure(Throwable failure) {
        Throwable current = failure;
        for (int depth = 0; current != null && depth < 16; depth++, current = current.getCause()) {
            if (current instanceof SSLHandshakeException || current instanceof CertificateException)
                return new Failure(false, "WS-COMPAT-PEER-TRUST-REJECTED");
            if (current instanceof WebSocketHandshakeException handshake) {
                int status = handshake.getResponse().statusCode();
                if (status == 408 || status == 425 || status == 429 || (status >= 500 && status <= 599))
                    return new Failure(true, "WS-COMPAT-CONNECTION-FAILED");
                return new Failure(false, status == 401 || status == 403
                        ? "WS-COMPAT-ENDPOINT-ACCESS-DENIED" : "WS-COMPAT-ENDPOINT-REJECTED");
            }
            if (current instanceof UnresolvedAddressException)
                return new Failure(true, "WS-COMPAT-CONNECTION-FAILED");
            if (current instanceof ProtocolException)
                return new Failure(false, "WS-COMPAT-PROTOCOL");
            if (current instanceof IllegalArgumentException || current instanceof SecurityException)
                return new Failure(false, "WS-COMPAT-CONNECTION-CONFIGURATION-INVALID");
        }
        return new Failure(true, "WS-COMPAT-CONNECTION-FAILED");
    }

    static String terminalCloseReason(int code) {
        if (code == 4001) return "WS-COMPAT-HANDSHAKE-REJECTED";
        if (code == 1002 || code == 1003 || code == 1007 || code == 1009 || code == 1010 || code == 4002)
            return "WS-COMPAT-PROTOCOL";
        if (code == 1015) return "WS-COMPAT-PEER-TRUST-REJECTED";
        // 4003 is the companion's documented peer-health timeout, not an auth denial.
        if (code == 1008 || (code >= 4000 && code <= 4999 && code != 4003) || code < 1000 || code >= 5000)
            return "WS-COMPAT-ENDPOINT-REJECTED";
        return null;
    }
}
