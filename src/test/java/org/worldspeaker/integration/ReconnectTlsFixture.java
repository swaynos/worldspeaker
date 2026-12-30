package org.worldspeaker.integration;
import com.sun.net.httpserver.*;
import java.net.*;
import java.nio.file.*;
import java.security.*;
import java.util.*;
import java.util.concurrent.*;
import java.util.concurrent.atomic.*;
import javax.net.ssl.*;
import org.worldspeaker.compat.*;
import org.worldspeaker.generated.DeploymentFacts;
final class ReconnectTlsFixture {
 static void exercise(Path store,Path anchor,boolean trusted)throws Exception {
  var keys=KeyStore.getInstance("PKCS12");try(var in=Files.newInputStream(store)){keys.load(in,"fixture".toCharArray());}
  var managers=KeyManagerFactory.getInstance(KeyManagerFactory.getDefaultAlgorithm());managers.init(keys,"fixture".toCharArray());
  var ssl=SSLContext.getInstance("TLSv1.3");ssl.init(managers.getKeyManagers(),null,null);
  var count=new AtomicInteger();var executor=Executors.newCachedThreadPool(r->{var t=new Thread(r,"tls-reconnect-fixture");t.setDaemon(true);return t;});
  var server=HttpsServer.create(new InetSocketAddress("127.0.0.1",0),0);server.setHttpsConfigurator(new HttpsConfigurator(ssl));server.setExecutor(executor);
  server.createContext("/",exchange->{count.incrementAndGet();exchange.sendResponseHeaders(401,-1);exchange.close();});server.start();
  String before=System.getProperty("worldspeaker.ca");
  try {
  System.setProperty("worldspeaker.ca",anchor.toRealPath().toString());
  var binding=new ConfiguredBinding("tls-fixture","fixture-world","fixture-character","fixture-agent");
  var config=new CompanionConfig(URI.create("wss://127.0.0.1:"+server.getAddress().getPort()),new byte[32],binding,"Hello {player}","Fixture",InteractionPolicy.denyAll());
  var facts=new RuntimeFacts(DeploymentFacts.MINECRAFT_VERSION,DeploymentFacts.FABRIC_LOADER_VERSION,DeploymentFacts.FABRIC_API_VERSION,Integer.parseInt(DeploymentFacts.JAVA_MAJOR),DeploymentFacts.JAVA_VENDOR,DeploymentFacts.JAVA_RUNTIME_VERSION);
  var gate=new CompatibilityGate(binding);gate.checkLocal(facts);var diagnostic=new LinkedBlockingQueue<String>();
  try(var client=new BoundCompanionClient(config,facts,gate,ignored->{throw new AssertionError("unexpected dialogue");},diagnostic::add)){
   client.start();String reason=diagnostic.poll(8,TimeUnit.SECONDS);
   String expected=trusted?"WS-COMPAT-ENDPOINT-ACCESS-DENIED":"WS-COMPAT-PEER-TRUST-REJECTED";
   if(!expected.equals(reason)||client.isReady())throw new AssertionError("wrong TLS/endpoint disposition: "+reason);
   var permanent=BoundCompanionClient.class.getDeclaredField("permanentlyUnavailable");permanent.setAccessible(true);
   var scheduled=BoundCompanionClient.class.getDeclaredField("reconnectScheduled");scheduled.setAccessible(true);
   if(!permanent.getBoolean(client)||((AtomicBoolean)scheduled.get(client)).get())throw new AssertionError("authority failure must not schedule retries");
   client.start();if(!client.awaitOwnerBarrierForTests(2,TimeUnit.SECONDS))throw new AssertionError("owner did not drain");
   if(count.get()!=(trusted?1:0))throw new AssertionError("unexpected authenticated HTTP requests");
   System.out.println("PASS actual JDK TLS trusted="+trusted+" terminal="+reason+" httpRequests="+count.get()+" retriesScheduled=false");
  }
  }finally{if(before==null)System.clearProperty("worldspeaker.ca");else System.setProperty("worldspeaker.ca",before);server.stop(0);executor.shutdownNow();if(!executor.awaitTermination(3,TimeUnit.SECONDS))throw new AssertionError("fixture threads leaked");}
 }
}
