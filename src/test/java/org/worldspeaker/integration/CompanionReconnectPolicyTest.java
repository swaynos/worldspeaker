package org.worldspeaker.integration;

import java.io.IOException;
import java.net.*;
import java.net.http.*;
import java.security.cert.CertificateException;
import java.util.*;
import java.util.concurrent.CompletionException;
import javax.net.ssl.*;
import org.junit.jupiter.api.Test;
import static org.junit.jupiter.api.Assertions.*;

class CompanionReconnectPolicyTest {
    private record Response(int statusCode) implements HttpResponse<Void> {
        public HttpRequest request(){return HttpRequest.newBuilder(uri()).build();}
        public Optional<HttpResponse<Void>> previousResponse(){return Optional.empty();}
        public HttpHeaders headers(){return HttpHeaders.of(Map.of(),(a,b)->true);}
        public Void body(){return null;}
        public Optional<SSLSession> sslSession(){return Optional.empty();}
        public URI uri(){return URI.create("http://127.0.0.1/");}
        public HttpClient.Version version(){return HttpClient.Version.HTTP_1_1;}
    }
    @Test void backoffSaturatesWithoutExhaustionOrCounterOverflow(){
        long[] expected={1000,2000,4000,8000,16000,32000,60000};int step=0;
        for(int i=0;i<10000;i++){
            assertEquals(expected[Math.min(i,6)],CompanionReconnectPolicy.delayMillis(step));
            step=CompanionReconnectPolicy.advance(step);assertTrue(step>=0&&step<=6);
        }
        assertEquals(6,CompanionReconnectPolicy.advance(Integer.MAX_VALUE));
        assertEquals(60000,CompanionReconnectPolicy.delayMillis(Integer.MAX_VALUE));
        assertThrows(IllegalArgumentException.class,()->CompanionReconnectPolicy.delayMillis(-1));
    }
    @Test void explicitHttpAuthorityAndUpgradeRejectionsDoNotBecomeRetries(){
        for(int status:new int[]{101,200,301,302,400,401,403,404,405,410,426,499,600}){
            var result=CompanionReconnectPolicy.failure(new CompletionException(new WebSocketHandshakeException(new Response(status))));
            assertFalse(result.retryable(),"status "+status);
        }
    }
    @Test void recoverableHttpFailuresRemainRetryable(){
        for(int status:new int[]{408,425,429,500,502,503,504,599})
            assertTrue(CompanionReconnectPolicy.failure(new CompletionException(new WebSocketHandshakeException(new Response(status)))).retryable(),"status "+status);
    }
    @Test void wrappedTrustAndConfigurationFailuresHaveValueFreeTerminalDiagnostics(){
        for(Throwable error:List.of(new SSLHandshakeException("PRIVATE_CANARY"),new CertificateException("PRIVATE_CANARY"),new IllegalArgumentException("PRIVATE_CANARY"),new SecurityException("PRIVATE_CANARY"))){
            var result=CompanionReconnectPolicy.failure(new CompletionException(error));
            assertFalse(result.retryable());assertTrue(result.reason().startsWith("WS-COMPAT-"));assertFalse(result.reason().contains("CANARY"));
        }
    }
    @Test void dnsAndNetworkInterruptionsDifferFromProtocolRejection(){
        assertTrue(CompanionReconnectPolicy.failure(new ConnectException("fixture")).retryable());
        assertTrue(CompanionReconnectPolicy.failure(new IOException("fixture")).retryable());
        assertTrue(CompanionReconnectPolicy.failure(new CompletionException(new java.nio.channels.UnresolvedAddressException())).retryable());
        assertFalse(CompanionReconnectPolicy.failure(new ProtocolException("fixture")).retryable());
    }
    @Test void closeCodesKeepDocumentedHealthAndBusyFailuresDistinctFromDenial(){
        for(int code:new int[]{1000,1001,1005,1006,1011,1012,1013,4003})assertNull(CompanionReconnectPolicy.terminalCloseReason(code),"code "+code);
        for(int code:new int[]{0,1002,1003,1007,1008,1009,1010,1015,4001,4002,4004,4999,5000})assertNotNull(CompanionReconnectPolicy.terminalCloseReason(code),"code "+code);
    }
}
