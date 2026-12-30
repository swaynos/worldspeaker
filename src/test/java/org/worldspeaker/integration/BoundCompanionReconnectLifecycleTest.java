package org.worldspeaker.integration;
import com.google.gson.*;
import org.junit.jupiter.api.Test;
import java.lang.reflect.*;
import java.net.URI;
import java.net.http.WebSocket;
import java.util.concurrent.*;
import java.util.concurrent.atomic.*;
import org.worldspeaker.compat.*;
import org.worldspeaker.generated.DeploymentFacts;
import org.worldspeaker.runtime.BoundedIoLane;
import javax.net.ssl.SSLHandshakeException;

class BoundCompanionReconnectLifecycleTest {
 static void require(boolean condition,String what){if(!condition)throw new AssertionError(what);}
 static Object field(Object owner,String name)throws Exception{var f=owner.getClass().getDeclaredField(name);f.setAccessible(true);return f.get(owner);}
 static void time(Object owner,String name,long value)throws Exception{var f=owner.getClass().getDeclaredField(name);f.setAccessible(true);if(f.get(owner) instanceof AtomicLong clock)clock.set(value);else f.setLong(owner,value);}
 static class Socket {
  final BlockingQueue<String> writes=new LinkedBlockingQueue<>();
  final WebSocket socket=(WebSocket)Proxy.newProxyInstance(WebSocket.class.getClassLoader(),new Class<?>[]{WebSocket.class},(p,m,a)->{
   if(m.getName().equals("sendText")){writes.add(a[0].toString());return CompletableFuture.completedFuture(p);}
   if(m.getName().equals("sendClose"))return CompletableFuture.completedFuture(p);
   if(m.getName().equals("request"))return p;
   if(m.getReturnType()==boolean.class)return false;if(m.getReturnType()==long.class)return 0L;return null;
  });
 }
 static class Fixture implements AutoCloseable {
  final ConfiguredBinding binding=new ConfiguredBinding("lifecycle-fixture","fixture-world","fixture-character","fixture-agent");
  final CompanionConfig config=new CompanionConfig(URI.create("ws://127.0.0.1:1"),new byte[32],binding,"Hello {player}","Fixture",InteractionPolicy.denyAll());
  final RuntimeFacts facts=new RuntimeFacts(DeploymentFacts.MINECRAFT_VERSION,DeploymentFacts.FABRIC_LOADER_VERSION,DeploymentFacts.FABRIC_API_VERSION,Integer.parseInt(DeploymentFacts.JAVA_MAJOR),DeploymentFacts.JAVA_VENDOR,DeploymentFacts.JAVA_RUNTIME_VERSION);
  final PeerFacts peer=new PeerFacts(DeploymentFacts.DEPLOYMENT_ID,DeploymentFacts.MANIFEST_SHA256,DeploymentFacts.PROTOCOL,DeploymentFacts.OPENCLAW_VERSION,DeploymentFacts.NODE_VERSION,DeploymentFacts.COMPANION_VERSION,binding.serverId(),binding.worldId(),binding.characterId(),binding.agentId());
  final CompatibilityGate gate=new CompatibilityGate(binding);
  final BoundCompanionClient client;
  Fixture()throws Exception{
   gate.checkLocal(facts);client=new BoundCompanionClient(config,facts,gate,ignored->{throw new AssertionError("no dialogue expected");},ignored->{});
   ((ScheduledThreadPoolExecutor)field(client,"scheduler")).shutdownNow();require(client.awaitOwnerBarrierForTests(2,TimeUnit.SECONDS),"drain owner");
  }
  void authenticate(Socket socket)throws Exception{
   client.onOpen(socket.socket);String challenge="ERERERERERERERERERERERERERERERERERERERERERE";
   var first=peerFields(peer);first.addProperty("type","challenge");first.addProperty("challenge",challenge);first.addProperty("proof",PeerHandshake.serverChallengeProof(config,challenge,peer));
   client.onText(socket.socket,first.toString(),true).toCompletableFuture().join();String sent=socket.writes.poll(2,TimeUnit.SECONDS);require(sent!=null,"actual authenticated hello sent");
   String nonce=JsonParser.parseString(sent).getAsJsonObject().get("nonce").getAsString();var last=peerFields(peer);last.addProperty("type","welcome");last.addProperty("challenge",challenge);last.addProperty("nonce",nonce);last.addProperty("proof",PeerHandshake.serverProof(config,challenge,nonce,peer,peer.nodeVersion()));
   client.onText(socket.socket,last.toString(),true).toCompletableFuture().join();require(client.isReady(),"authenticated peer ready");require(client.awaitOwnerBarrierForTests(2,TimeUnit.SECONDS),"authenticated owner drained");
  }
  public void close(){client.close();}
 }
 static JsonObject peerFields(PeerFacts peer){
  var frame=new JsonObject();frame.addProperty("deploymentId",peer.deploymentId());frame.addProperty("manifestSha256",peer.manifestSha256());frame.addProperty("protocol",peer.protocol());frame.addProperty("hostVersion",peer.hostVersion());frame.addProperty("nodeVersion",peer.nodeVersion());frame.addProperty("companionVersion",peer.companionVersion());frame.addProperty("serverId",peer.serverId());frame.addProperty("worldId",peer.worldId());frame.addProperty("characterId",peer.characterId());frame.addProperty("agentId",peer.agentId());frame.addProperty("configurationHandshakeVersion",peer.configurationHandshakeVersion());frame.addProperty("configSetSha256",peer.configSetSha256());return frame;
 }
 static void maintenance(BoundCompanionClient client)throws Exception{
  var method=BoundCompanionClient.class.getDeclaredMethod("runMaintenance");method.setAccessible(true);var done=new CompletableFuture<Void>();
  require(((BoundedIoLane)field(client,"owner")).tryExecute(()->{try{method.invoke(client);done.complete(null);}catch(Throwable failure){done.completeExceptionally(failure);}}),"maintenance admitted");done.get(2,TimeUnit.SECONDS);
 }

 @Test void healthyResetRequiresSustainedAuthenticatedService() throws Exception {
  try(var f=new Fixture()){
   f.authenticate(new Socket());var attempts=(AtomicInteger)field(f.client,"reconnectAttempts");attempts.set(6);
   time(f.client,"authenticatedAtNanos",System.nanoTime()-TimeUnit.SECONDS.toNanos(29));time(f.client,"lastPeerHealthNanos",System.nanoTime());time(f.client,"nextHeartbeatAtNanos",System.nanoTime()+TimeUnit.SECONDS.toNanos(5));maintenance(f.client);
   require(attempts.get()==6,"brief successful handshake must not reset flapping backoff");
   time(f.client,"authenticatedAtNanos",System.nanoTime()-TimeUnit.SECONDS.toNanos(31));time(f.client,"lastPeerHealthNanos",System.nanoTime());maintenance(f.client);require(attempts.get()==0,"sustained authenticated health resets backoff");
  }
 }
 @Test void localHandshakeSilenceDoesNotMeanRejectedCredentials() throws Exception {
  try(var f=new Fixture()){
   var waiting=new Socket();f.client.onOpen(waiting.socket);require(f.client.awaitOwnerBarrierForTests(2,TimeUnit.SECONDS),"drain pre-handshake receive");
   time(f.client,"handshakeDeadlineNanos",System.nanoTime()-1);maintenance(f.client);
   require(((AtomicBoolean)field(f.client,"reconnectScheduled")).get(),"local handshake silence is retryable");
   require(!(boolean)field(f.client,"permanentlyUnavailable"),"silence must not be mislabeled bad credentials");
   require(waiting.writes.isEmpty(),"no challenge means no authenticated payload");
  }
 }
 @Test void lateReconnectIntentCannotRetireAHealthyOrDifferentGeneration() throws Exception {
  try(var f=new Fixture()){
   f.authenticate(new Socket());long generation=((AtomicLong)field(f.client,"connectionGeneration")).get();
   var delayed=BoundCompanionClient.class.getDeclaredMethod("scheduleReconnect",long.class);delayed.setAccessible(true);
   delayed.invoke(f.client,generation-1);delayed.invoke(f.client,generation);
   require(!((AtomicBoolean)field(f.client,"reconnectScheduled")).get(),"late loss scheduling cannot tear down a healthy authenticated peer");
   require(((AtomicInteger)field(f.client,"reconnectAttempts")).get()==0,"rejected stale scheduling consumes no retry step");
   require(f.client.isReady(),"healthy authority survives stale reconnect intent");
  }
 }
 @Test @org.junit.jupiter.api.Timeout(value = 10, unit = TimeUnit.SECONDS)
 void retryClaimRevalidatesThePublishedDeadlineUnderTheSchedulingLock() throws Exception {
  try (var f = new Fixture()) {
   var lock = (java.util.concurrent.locks.ReentrantLock) field(f.client, "outboundLock");
   var scheduled = (AtomicBoolean) field(f.client, "reconnectScheduled");
   var operation = BoundCompanionClient.class.getDeclaredMethod("runMaintenance");
   operation.setAccessible(true);
   var done = new CompletableFuture<Void>();
   long generation = f.client.connectionGenerationForTests();
   lock.lock();
   try {
    // Hold the exact publisher/claim boundary while maintenance observes pending intent.
    time(f.client, "nextReconnectAtNanos", System.nanoTime() - 1);
    scheduled.set(true);
    require(((BoundedIoLane) field(f.client, "owner")).tryExecute(() -> {
     try { operation.invoke(f.client); done.complete(null); }
     catch (Throwable failure) { done.completeExceptionally(failure); }
    }), "controlled maintenance admitted");
    long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(2);
    while (!lock.hasQueuedThreads() && System.nanoTime() < deadline) Thread.onSpinWait();
    require(lock.hasQueuedThreads(), "maintenance reached the scheduling boundary");
    time(f.client, "nextReconnectAtNanos", System.nanoTime() + TimeUnit.SECONDS.toNanos(60));
   } finally {
    lock.unlock();
   }
   done.get(2, TimeUnit.SECONDS);
   require(f.client.connectionGenerationForTests() == generation,
           "maintenance cannot start a connection before the published backoff deadline");
   require(scheduled.get(), "a not-yet-due retry remains pending");
  }
 }
 @Test void peerCloseCodesControlActualRetryAuthority() throws Exception {
  for(int code:new int[]{4001,4002,1008,4003,1013})try(var f=new Fixture()){
   var socket=new Socket();f.authenticate(socket);f.client.onClose(socket.socket,code,"fixture-only").toCompletableFuture().join();boolean terminal=CompanionReconnectPolicy.terminalCloseReason(code)!=null;
   require(!f.client.isReady(),"closed socket cannot remain ready");require(((AtomicBoolean)field(f.client,"reconnectScheduled")).get()!=terminal,"close classification drives retry scheduling");require((boolean)field(f.client,"permanentlyUnavailable")==terminal,"terminal close retires authority");
  }
 }
 @Test void staleTerminalSocketErrorCannotPoisonAFreshPeer() throws Exception {
  try(var f=new Fixture()){
   var old=new Socket();f.authenticate(old);f.client.onClose(old.socket,1006,"fixture-only").toCompletableFuture().join();
   ((AtomicBoolean)field(f.client,"reconnectScheduled")).set(false);var next=new Socket();f.authenticate(next);long generation=f.client.authenticatedPeerGeneration();
   f.client.onError(old.socket,new SSLHandshakeException("stale private fixture"));require(f.client.isReady(),"stale terminal error cannot poison a fresh peer");require(generation==f.client.authenticatedPeerGeneration(),"stale event cannot replace generation");
  }
 }
}
