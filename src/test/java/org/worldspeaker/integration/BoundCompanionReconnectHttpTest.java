package org.worldspeaker.integration;

import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.Timeout;
import org.worldspeaker.compat.CompatibilityGate;
import org.worldspeaker.compat.CompanionConfig;
import org.worldspeaker.compat.ConfiguredBinding;
import org.worldspeaker.compat.PeerFacts;
import org.worldspeaker.compat.RuntimeFacts;
import org.worldspeaker.generated.DeploymentFacts;

import java.io.ByteArrayOutputStream;
import java.io.DataInputStream;
import java.io.EOFException;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.Base64;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.junit.jupiter.api.Assertions.assertFalse;

class BoundCompanionReconnectHttpTest {
    private static final String CHALLENGE = "ERERERERERERERERERERERERERERERERERERERERERE";

    @Test @Timeout(value=35,unit=TimeUnit.SECONDS)
    void actualJdkClientAuthenticatesWhenPeerRecoversAfterFourRejectedUpgrades() throws Exception {
        Fixture f=fixture();
        try(OutageLoopbackPeer peer=new OutageLoopbackPeer(f.config(),f.peer(),4,503)) {
            peer.start();var config=new CompanionConfig(URI.create("ws://127.0.0.1:"+peer.port()),f.secret(),f.binding(),"Hello {player}","Fixture",org.worldspeaker.compat.InteractionPolicy.denyAll());
            var gate=new CompatibilityGate(f.binding());gate.checkLocal(f.local());
            try(var client=new BoundCompanionClient(config,f.local(),gate,ignored->{throw new AssertionError("no dialogue requested");},ignored->{})) {
                client.start();awaitReady(client);
                assertTrue(peer.attempts.get()>=5,"transient retry must continue beyond the former three-retry budget");
                assertTrue(client.authenticatedPeerGeneration()>=0,"the final connection is actually authenticated, not only attempted");
            }
        }
    }
    @Test @Timeout(value=15,unit=TimeUnit.SECONDS)
    void http401DenialIsNotRetriedWithUnchangedAuthority() throws Exception { denied(401); }
    @Test @Timeout(value=15,unit=TimeUnit.SECONDS)
    void http403DenialIsNotRetriedWithUnchangedAuthority() throws Exception { denied(403); }
    private static void denied(int status) throws Exception {
        Fixture f=fixture();
        try(OutageLoopbackPeer peer=new OutageLoopbackPeer(f.config(),f.peer(),Integer.MAX_VALUE,status)) {
            peer.start();var config=new CompanionConfig(URI.create("ws://127.0.0.1:"+peer.port()),f.secret(),f.binding(),"Hello {player}","Fixture",org.worldspeaker.compat.InteractionPolicy.denyAll());
            var gate=new CompatibilityGate(f.binding());gate.checkLocal(f.local());var reasons=new LinkedBlockingQueue<String>();
            try(var client=new BoundCompanionClient(config,f.local(),gate,ignored->{throw new AssertionError("no dialogue requested");},reasons::add)) {
                client.start();assertTrue(peer.firstAttempt.await(5,TimeUnit.SECONDS),"actual initial upgrade reached fixture");
                assertEquals("WS-COMPAT-ENDPOINT-ACCESS-DENIED",reasons.poll(5,TimeUnit.SECONDS));
                assertFalse(peer.secondAttempt.await(2,TimeUnit.SECONDS),"denied endpoint must not receive automatic credential retries");
                assertEquals(1,peer.attempts.get());assertFalse(client.isReady());
            }
        }
    }

    private static void awaitReady(BoundCompanionClient client) throws InterruptedException {
        long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(25);
        while (!client.isReady() && System.nanoTime() < deadline) Thread.sleep(10);
        assertTrue(client.isReady(), "JDK loopback handshake completes");
    }

    private static Fixture fixture() {
        byte[] secret = new byte[32];
        for (int index = 0; index < secret.length; index++) secret[index] = (byte) index;
        ConfiguredBinding binding = new ConfiguredBinding("server-test", "world-test", "character-test", "agent-test");
        RuntimeFacts local = new RuntimeFacts(
                DeploymentFacts.MINECRAFT_VERSION, DeploymentFacts.FABRIC_LOADER_VERSION, DeploymentFacts.FABRIC_API_VERSION,
                Integer.parseInt(DeploymentFacts.JAVA_MAJOR), DeploymentFacts.JAVA_VENDOR, DeploymentFacts.JAVA_RUNTIME_VERSION);
        PeerFacts peer = new PeerFacts(
                DeploymentFacts.DEPLOYMENT_ID, DeploymentFacts.MANIFEST_SHA256, DeploymentFacts.PROTOCOL,
                DeploymentFacts.OPENCLAW_VERSION, DeploymentFacts.NODE_VERSION, DeploymentFacts.COMPANION_VERSION,
                binding.serverId(), binding.worldId(), binding.characterId(), binding.agentId());
        CompanionConfig config = new CompanionConfig(URI.create("ws://127.0.0.1:1"), secret, binding, "Hello {player}",
                "Archivist", org.worldspeaker.compat.InteractionPolicy.denyAll());
        return new Fixture(secret, binding, local, peer, config);
    }

    private static JsonObject peerFields(PeerFacts peer) {
        JsonObject frame = new JsonObject();
        frame.addProperty("deploymentId", peer.deploymentId());
        frame.addProperty("manifestSha256", peer.manifestSha256());
        frame.addProperty("protocol", peer.protocol());
        frame.addProperty("hostVersion", peer.hostVersion());
        frame.addProperty("nodeVersion", peer.nodeVersion());
        frame.addProperty("companionVersion", peer.companionVersion());
        frame.addProperty("serverId", peer.serverId());
        frame.addProperty("worldId", peer.worldId());
        frame.addProperty("characterId", peer.characterId());
        frame.addProperty("agentId", peer.agentId());
        frame.addProperty("configurationHandshakeVersion", peer.configurationHandshakeVersion());
        frame.addProperty("configSetSha256", peer.configSetSha256());
        return frame;
    }

    private record Fixture(byte[] secret, ConfiguredBinding binding, RuntimeFacts local, PeerFacts peer, CompanionConfig config) {}

    private static final class OutageLoopbackPeer implements AutoCloseable {
        private static final String WEBSOCKET_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

        private final CompanionConfig config;
        private final PeerFacts peer;
        private final ServerSocket listener;
        private final CountDownLatch firstAttempt = new CountDownLatch(1);
        private final CountDownLatch secondAttempt = new CountDownLatch(1);
        private final AtomicInteger attempts = new AtomicInteger();
        private final int rejections;
        private final int rejectionStatus;
        private final CountDownLatch release = new CountDownLatch(1);
        private final AtomicReference<Throwable> failure = new AtomicReference<>();
        private volatile Socket acceptedSocket;
        private Thread thread;

        private OutageLoopbackPeer(CompanionConfig config, PeerFacts peer,int rejections,int rejectionStatus) throws IOException {
            this.config = config;
            this.peer = peer;
            this.rejections=rejections;
            this.rejectionStatus=rejectionStatus;
            listener = new ServerSocket(0, 1, InetAddress.getByName("127.0.0.1"));
            listener.setReceiveBufferSize(1_024);
        }

        private int port() {
            return listener.getLocalPort();
        }

        private void start() {
            thread = new Thread(this::serve, "worldspeaker-jdk-loopback-peer");
            thread.setDaemon(true);
            thread.start();
        }

        private void serve() {
            try {
                while(release.getCount()!=0)try(Socket socket=listener.accept()) {
                    acceptedSocket=socket;socket.setSoTimeout(5000);socket.setTcpNoDelay(true);
                    DataInputStream input=new DataInputStream(socket.getInputStream());
                    OutputStream output=socket.getOutputStream();
                    String request=readHttpHeaders(input);int number=attempts.incrementAndGet();
                    if(number<=rejections) {
                        output.write(("HTTP/1.1 "+rejectionStatus+" Fixture\r\nConnection: close\r\nContent-Length: 0\r\n\r\n").getBytes(StandardCharsets.US_ASCII));output.flush();
                        firstAttempt.countDown();if(number>=2)secondAttempt.countDown();continue;
                    }
                    String key=headerValue(request,"Sec-WebSocket-Key");
                    String accept=Base64.getEncoder().encodeToString(MessageDigest.getInstance("SHA-1").digest((key+WEBSOCKET_GUID).getBytes(StandardCharsets.US_ASCII)));
                    output.write(("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: "+accept+"\r\n\r\n").getBytes(StandardCharsets.US_ASCII));output.flush();
                    firstAttempt.countDown();if(number>=2)secondAttempt.countDown();
                    JsonObject challenge=peerFields(peer);challenge.addProperty("type","challenge");challenge.addProperty("challenge",CHALLENGE);challenge.addProperty("proof",PeerHandshake.serverChallengeProof(config,CHALLENGE,peer));writeServerText(output,challenge.toString());
                    JsonObject hello=JsonParser.parseString(readClientText(input)).getAsJsonObject();String nonce=hello.get("nonce").getAsString();
                    JsonObject welcome=peerFields(peer);welcome.addProperty("type","welcome");welcome.addProperty("challenge",CHALLENGE);welcome.addProperty("nonce",nonce);welcome.addProperty("proof",PeerHandshake.serverProof(config,CHALLENGE,nonce,peer,peer.nodeVersion()));writeServerText(output,welcome.toString());
                    release.await();break;
                }
            } catch(Throwable error) {
                if(release.getCount()!=0)failure.compareAndSet(null,error);
                firstAttempt.countDown();
            }
        }

        @Override
        public void close() throws Exception {
            release.countDown();
            listener.close();
            Socket socket = acceptedSocket;
            if (socket != null) socket.close();
            if (thread != null) {thread.join(2_000);assertFalse(thread.isAlive(),"local peer thread reaped");}
            Throwable thrown = failure.get();
            if (thrown != null) throw new AssertionError("loopback peer failed", thrown);
        }

        private static String readHttpHeaders(InputStream input) throws IOException {
            ByteArrayOutputStream bytes = new ByteArrayOutputStream();
            int matched = 0;
            while (bytes.size() < 16 * 1024) {
                int value = input.read();
                if (value < 0) throw new EOFException("HTTP upgrade request ended early");
                bytes.write(value);
                matched = switch (matched) {
                    case 0 -> value == '\r' ? 1 : 0;
                    case 1 -> value == '\n' ? 2 : value == '\r' ? 1 : 0;
                    case 2 -> value == '\r' ? 3 : 0;
                    case 3 -> value == '\n' ? 4 : 0;
                    default -> matched;
                };
                if (matched == 4) return bytes.toString(StandardCharsets.US_ASCII);
            }
            throw new IOException("HTTP upgrade headers exceed test limit");
        }

        private static String headerValue(String headers, String name) throws IOException {
            for (String line : headers.split("\\r\\n")) {
                int separator = line.indexOf(':');
                if (separator > 0 && line.substring(0, separator).equalsIgnoreCase(name)) return line.substring(separator + 1).trim();
            }
            throw new IOException("missing HTTP header " + name);
        }

        private static String readClientText(DataInputStream input) throws IOException {
            while (true) {
                int first = input.readUnsignedByte();
                int second = input.readUnsignedByte();
                int opcode = first & 0x0f;
                boolean masked = (second & 0x80) != 0;
                long length = second & 0x7f;
                if (length == 126) length = input.readUnsignedShort();
                else if (length == 127) length = input.readLong();
                if (length < 0 || length > 64 * 1024) throw new IOException("invalid test frame length " + length);
                byte[] mask = masked ? input.readNBytes(4) : new byte[0];
                if (masked && mask.length != 4) throw new EOFException("truncated client mask");
                byte[] payload = input.readNBytes((int) length);
                if (payload.length != length) throw new EOFException("truncated client frame");
                if (masked) for (int index = 0; index < payload.length; index++) payload[index] ^= mask[index & 3];
                if (opcode == 0x1) return new String(payload, StandardCharsets.UTF_8);
                if (opcode == 0x8) throw new EOFException("client closed before peer read limit");
            }
        }

        private static void writeServerText(OutputStream output, String text) throws IOException {
            byte[] payload = text.getBytes(StandardCharsets.UTF_8);
            output.write(0x81);
            if (payload.length < 126) {
                output.write(payload.length);
            } else if (payload.length <= 0xffff) {
                output.write(126);
                output.write((payload.length >>> 8) & 0xff);
                output.write(payload.length & 0xff);
            } else {
                output.write(127);
                for (int shift = 56; shift >= 0; shift -= 8) output.write((int) (payload.length >>> shift) & 0xff);
            }
            output.write(payload);
            output.flush();
        }
    }
}
