import org.worldspeaker.bootstrap.AttributedEvent;
import org.worldspeaker.compat.*;
import org.worldspeaker.integration.BoundCompanionClient;
import org.worldspeaker.generated.DeploymentFacts;
import java.util.*;
import java.nio.file.*;
import java.util.concurrent.*;
import com.google.gson.JsonObject;
class Native {
 public static void main(String[] args)throws Exception{
 int port=Integer.parseInt(args[1]);
 var player=UUID.randomUUID();
 var base=StartupConfigTestFiles.createPrivate(Path.of(args[0]),Map.of("endpoint","wss://127.0.0.1:"+port,"companionPort",args[1],"agentId","zeus","characterId","zeus","characterDisplayName","Zeus","conversationAllowedPlayers",player.toString()));
 var dir=base.getParent();var file=dir.resolve("startup.json");
 Files.writeString(file,Files.readString(file).replace(dir.resolve("credential.txt").toString(),"peer.key"));
 Files.move(dir.resolve("credential.txt"),dir.resolve("peer.key"));
 Files.writeString(file,Files.readString(file).replace("127.0.0.1:"+port,"127.0.0.1:"+args[2]));
 var s=StartupConfig.load(base);
 System.out.println(base.getParent().resolve("startup.json"));
 var facts=new RuntimeFacts(DeploymentFacts.MINECRAFT_VERSION,DeploymentFacts.FABRIC_LOADER_VERSION,DeploymentFacts.FABRIC_API_VERSION,25,DeploymentFacts.JAVA_VENDOR,DeploymentFacts.JAVA_RUNTIME_VERSION);
 var gate=new CompatibilityGate(s.serverConfig().binding(),s.configSetSha256());gate.checkLocal(facts);
 System.out.println(BoundCompanionClient.class.getProtectionDomain().getCodeSource().getLocation());var q=new LinkedBlockingQueue<JsonObject>();
 var client=new BoundCompanionClient(s.serverConfig(),facts,gate,q::add,System.err::println);
 try{
 if(System.in.read()<0)return;client.start();long until=System.nanoTime()+TimeUnit.SECONDS.toNanos(12);
 while(!client.isReady()&&System.nanoTime()<until)Thread.sleep(50);
 if(!client.isReady())throw new Exception("not ready");
 long old=client.authenticatedPeerGeneration(); Files.createFile(Path.of(args[0],"drop"));
 until=System.nanoTime()+TimeUnit.SECONDS.toNanos(12);
 while((!client.isReady()||client.authenticatedPeerGeneration()==old)&&System.nanoTime()<until)Thread.sleep(25);
 if(!client.isReady()||client.authenticatedPeerGeneration()==old)throw new Exception("no automatic reconnect");
 System.out.println("PASS Java reauthenticated after forced TCP drop, new generation");
 String req=UUID.randomUUID().toString(),inv=UUID.randomUUID().toString();
 var event=new AttributedEvent("fixture-server","fixture-world","zeus","zeus",UUID.randomUUID(),UUID.randomUUID(),System.currentTimeMillis(),System.nanoTime(),"live","command",player,"Requester","minecraft:the_nether","Hello Zeus");
 if(!client.sendDialogueRequest(req,inv,event,UUID.randomUUID().toString(),null,null))throw new Exception("send refused");
 long deadline=System.nanoTime()+TimeUnit.SECONDS.toNanos(22);
 while(!Files.exists(Path.of(args[0],"inflight"))&&System.nanoTime()<deadline) Thread.sleep(25);
 if(!Files.exists(Path.of(args[0],"inflight")))throw new Exception("no provider turn");
 var sent=new CompletableFuture<String>();
 if(!client.cancelDialogueRequest(req,inv,player.toString(),client.authenticatedPeerGeneration(),v->sent.complete(v.name()))||!sent.get(3,TimeUnit.SECONDS).equals("SEND_COMPLETED"))throw new Exception("cancel failed");
 Files.createFile(Path.of(args[0],"cancelled"));
 if(q.poll(4,TimeUnit.SECONDS)!=null||!client.isReady())throw new Exception("late delivery or lost connection");
 System.out.println("PASS Java cancellation no late reply; authenticated peer still ready");
 req=UUID.randomUUID().toString();inv=UUID.randomUUID().toString();
 var next=new AttributedEvent("fixture-server","fixture-world","zeus","zeus",UUID.randomUUID(),UUID.randomUUID(),System.currentTimeMillis(),System.nanoTime(),"live","command",player,"Requester","minecraft:the_end","Hello Zeus again");
 if(!client.sendDialogueRequest(req,inv,next,UUID.randomUUID().toString(),null,null))throw new Exception("second send refused");
 var reply=q.poll(30,TimeUnit.SECONDS);
 if(reply==null||!req.equals(reply.get("requestId").getAsString())||!inv.equals(reply.get("invocationId").getAsString())||!reply.has("text")||!reply.get("text").getAsString().equals("Greetings"))throw new Exception("missing or wrong final: "+reply);
 System.out.println("PASS authenticated Java mod client matched reply and invocation: Greetings");
 }finally{client.close();}
 }
}
