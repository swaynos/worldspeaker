package org.worldspeaker.integration;

import java.nio.file.Files;
import java.nio.file.Path;
import java.security.KeyStore;
import java.security.cert.CertificateFactory;
import java.security.cert.X509Certificate;
import javax.net.ssl.SSLContext;
import javax.net.ssl.TrustManagerFactory;

/** Dedicated trust anchor; never change the JVM trust store or hostname verifier. */
final class PeerTrust {
    static SSLContext load() {
        try {
            Path ca = Path.of(System.getProperty("worldspeaker.ca", ""));
            if (!ca.isAbsolute() || !ca.toRealPath().equals(ca) || Files.size(ca) > 16384 ||
                    Boolean.getBoolean("jdk.internal.httpclient.disableHostnameVerification")) {
                throw new IllegalArgumentException("Invalid Worldspeaker trust configuration");
            }
            KeyStore trust = KeyStore.getInstance("PKCS12");
            trust.load(null, null);
            try (var input = Files.newInputStream(ca)) {
                var anchor = (X509Certificate) CertificateFactory.getInstance("X.509").generateCertificate(input);
                anchor.checkValidity();
                if (anchor.getBasicConstraints() < 0) throw new IllegalArgumentException("Expected CA certificate");
                trust.setCertificateEntry("worldspeaker", anchor);
            }
            var managers = TrustManagerFactory.getInstance(TrustManagerFactory.getDefaultAlgorithm());
            managers.init(trust);
            var context = SSLContext.getInstance("TLSv1.3");
            context.init(null, managers.getTrustManagers(), null);
            return context;
        } catch (java.io.IOException | java.security.GeneralSecurityException failure) {
            throw new IllegalStateException("Worldspeaker trust unavailable", failure);
        }
    }
}
