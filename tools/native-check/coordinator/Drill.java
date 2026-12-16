package org.worldspeaker.economy;
import net.fabricmc.api.ModInitializer;
import net.fabricmc.fabric.api.event.lifecycle.v1.ServerLifecycleEvents;
import net.minecraft.server.MinecraftServer;
import net.minecraft.world.level.block.entity.*;
import net.minecraft.world.level.block.Blocks;
import net.minecraft.world.item.*;
import net.minecraft.core.BlockPos;
import java.nio.file.*;
import java.util.*;
import java.time.Clock;
import org.worldspeaker.bootstrap.OfferingConversation;
import org.worldspeaker.bootstrap.InteractionIngress;
import java.util.function.Consumer;
import static org.worldspeaker.bootstrap.OfferingConversation.*;
import static org.worldspeaker.economy.ExchangeJournal.*;
import static org.worldspeaker.economy.ExchangeJournal.Effect.*;
import static org.worldspeaker.economy.ContainerReceipts.*;
public class Drill implements ModInitializer {
 // Only the actor, line of sight, consent and agreed effects are synthetic.
 // Synchronous only in this isolated startup drill. Production uses the assessment worker.
 static Assessment evaluate(String request,boolean verify){
  var result=RepositoryAssessmentBridge.invoke("/operator/run","/catalogue",request,verify,8000);
  System.out.println("WS-DRILL "+(verify?"check ":"assess ")+result.status());
  return result;
 }
 static Assessment verifyContext(String hash){
  return evaluate("{\"schemaVersion\":2,\"context\":\""+hash+"\"}",true);
 }
 static String current(Terms terms){
  var result=verifyContext(terms.catalogueHash());
  check(result.status().equals("VALUED")&&result.context().equals(terms.catalogueHash()));
  return result.context();
 }
 static final class Port implements Access, WorldOfferingRepository.Access {
  final BaseContainerBlockEntity block; final Context ctx; final String kind;
  final WorldOfferingRepository.Position pos;
  final OfferingConversation conversation=new OfferingConversation(this,lane);
  Port(UUID actor,BaseContainerBlockEntity block,BlockPos x,String kind){
   this.block=block;this.kind=kind;pos=new WorldOfferingRepository.Position(x.getX(),x.getY(),x.getZ());
   ctx=new Context(new InteractionIngress.SourceFacts(true,true,true,actor,"Drill","minecraft:overworld",new Object(),(org.worldspeaker.bootstrap.ServerConnectionGeneration)()->1L),s.overworld(),this,this,1,1,1,"zeus");
  }
  public long now(){return System.nanoTime();}
  public Context current(UUID id){return ctx.source().playerId().equals(id)?ctx:null;}
  public WorldOfferingRepository.Access repository(Context c){return this;}
  public WorldOfferingRepository.Hit look(){return new WorldOfferingRepository.Hit(pos,true,true);}
  public boolean loaded(WorldOfferingRepository.Position p){return pos.equals(p);}
  public WorldOfferingRepository.Part part(WorldOfferingRepository.Position p){return new WorldOfferingRepository.Part(pos,block,kind,27,true,false,false,false,null);}
  public ItemStack item(WorldOfferingRepository.Part p,int slot){return block.getItem(slot);}
  String stamp;
  public boolean assess(String req,Consumer<Assessment> done){
   var result=evaluate(req,false);check(result.status().equals("VALUED"));
   stamp=result.context();done.accept(result);return true;
  }
  public boolean verify(String hash,Consumer<Assessment> done){done.accept(verifyContext(hash));return true;}
  public void tick(){} public void close(){}
  void say(String text,boolean first){
   var capture=InteractionIngress.Captured.capture(this::now,InteractionIngress.Origin.NATURAL_ADDRESS);
   if(!first){var anchor=conversation.contextual(ctx,text,now());capture=capture.asFollowup(anchor.conversationId(),anchor.replyToMessageId());}
   conversation.accept(ctx,text,first,"Zeus",List.of(),capture,msg->true);
  }
  OfferingExchange.Agreement inspect(UUID id,BlockPos y){
   say("Zeus, I have an offering",true);say("the "+kind+" I'm looking at",false);say("yes",false);
   var agreement=OfferingExchange.propose(conversation,ctx,stamp,id,System.currentTimeMillis()+30000,"slot0:2 diamonds",y+" 1 stone");
   check(agreement!=null&&conversation.claim(ctx,stamp)==null);return agreement;
  }
 }
 static MinecraftServer s;
 static void check(boolean ok){if(!ok)throw new AssertionError();}
 static State state(BaseContainerBlockEntity a,BaseContainerBlockEntity b)throws Exception{return new State(capture(a,s.registryAccess()),capture(b,s.registryAccess()));}
 static ExchangeLane lane;static Port port;static BaseContainerBlockEntity a,b;static boolean done;static int phase,step,accepted;static UUID actor=UUID.randomUUID();static String token;
 static void finish(){done=true;System.out.println("WS-DRILL PASS phase="+phase+" status="+lane.status()+" pending="+lane.recovery().size());System.out.flush();if(phase==1||phase==2)Runtime.getRuntime().halt(70+phase);}
 public void onInitialize(){
  net.fabricmc.fabric.api.event.lifecycle.v1.ServerTickEvents.END_SERVER_TICK.register(server->{
   if(done)return;
   try{run(server);}catch(Throwable x){x.printStackTrace();Runtime.getRuntime().halt(91);}
  });
 }
 static void send(String action,int source){
  Object conn=source==1?new Object():port.ctx.source().connection();
  var packet=org.worldspeaker.bootstrap.InvocationCapture.capture(System::nanoTime,System::currentTimeMillis,conn,1,org.worldspeaker.bootstrap.InvocationCapture.Source.SIGNED_COMMAND);
  var capture=source==2?InteractionIngress.Captured.capture(System::nanoTime,InteractionIngress.Origin.COMMAND):InteractionIngress.Captured.fromPacket(packet,InteractionIngress.Origin.COMMAND,System.nanoTime());
  if(source==0&&action.equals("accept")&&lastEvent==null)lastEvent=packet.eventId();
  port.conversation.accept(port.ctx,"Zeus, "+action+" exchange "+token,true,"Zeus",List.of(),capture,msg->{check(msg.startsWith("Exchange cancelled"));step=3;return true;});
 }
 static ExchangeCoordinator coordinator;
 static class Adapter implements ExchangeCoordinator.World {
  public ExchangeCoordinator.Containers resolve(Terms t){return new ExchangeCoordinator.Containers(a,b,s.registryAccess());}
  public boolean authorized(Terms t,ExchangeCoordinator.Containers pair,Effect effect){
   return s.isSameThread()&&s.overworld().getBlockEntity(a.getBlockPos())==a&&s.overworld().getBlockEntity(b.getBlockPos())==b&&b.isEmpty()&&current(t).equals(t.catalogueHash());
  }
  public Plan predict(Entry e,ExchangeCoordinator.Containers pair)throws java.io.IOException{
   check(++accepted==1&&step==6&&lastEvent.equals(e.consentEvent()));
   var pa=new ChestBlockEntity(a.getBlockPos(),Blocks.CHEST.defaultBlockState());var pb=new BarrelBlockEntity(b.getBlockPos(),Blocks.BARREL.defaultBlockState());
   pa.setItem(0,new ItemStack(Items.DIAMOND));pb.setItem(0,new ItemStack(Items.STONE));stamp(pa,e,PAYMENT);stamp(pb,e,REWARD);
   var before=pair.capture();var after=OfferingExchange.capture(pa,pb,s.registryAccess());
   return new Plan(new Images(before.source().hash(),after.source().hash()),new Images(before.destination().hash(),after.destination().hash()));
  }
  public void apply(Terms t,ExchangeCoordinator.Containers pair,Effect effect){
   check(s.isSameThread());if(effect==PAYMENT){check(phase==1);a.removeItem(0,2);}else{check(phase==2);b.setItem(0,new ItemStack(Items.STONE));}
  }
  public void readDurable(Entry e,Consumer<State> callback){
   if((phase==1&&e.stage()==Stage.PAYMENT_INTENT)||(phase==2&&e.stage()==Stage.REWARD_INTENT)){
    check(a.getItem(0).getCount()==1&&b.isEmpty()==(phase==1));check(s.saveEverything(false,true,true));finish();return;
   }
   try{var disk=state(a,b);callback.accept(disk);callback.accept(disk);}catch(Exception failure){throw new RuntimeException(failure);}
  }
  public void report(Terms t,ExchangeCoordinator.Outcome outcome){
   check(phase==3&&outcome==ExchangeCoordinator.Outcome.COMPLETED&&lane.recovery().isEmpty());
   System.out.println("WS-DRILL coordinator completed after persisted reward");finish();
  }
 }
 static void propose(){
  port.say("Zeus, I have an offering",true);port.say("the chest I'm looking at",false);port.say("yes",false);
  check(coordinator.offer(port.conversation,port,port.ctx,port.stamp,"slot0: 2 diamonds","barrel 128,290,131: 1 stone",msg->{
   check(msg.contains("chest:128,290,128")&&msg.contains("2 diamonds")&&msg.contains("1 stone"));token=msg.substring(msg.lastIndexOf(' ')+1);step++;return true;
  }));
 }
 static UUID lastEvent;
 static void run(MinecraftServer server)throws Exception{
  if(lane==null){s=server;phase=Integer.getInteger("drill");var cls=org.worldspeaker.WorldspeakerServer.class;var f=cls.getDeclaredField("ACTIVE_SERVICES");f.setAccessible(true);var owner=((java.util.concurrent.atomic.AtomicReference<?>)f.get(null)).get();var field=owner.getClass().getDeclaredField("exchanges");field.setAccessible(true);lane=(ExchangeLane)field.get(owner);check(lane!=null);}
  if(lane.status()==ExchangeLane.Status.OPENING)return;
  if(phase==5){check(lane.status()==ExchangeLane.Status.FAILED);finish();return;}
  if(step==0){coordinator=new ExchangeCoordinator(lane,new Adapter());var w=s.overworld();var x=new BlockPos(128,290,128);var y=x.offset(0,0,3);w.setChunkForced(8,8,true);w.getChunkAt(x);
   if(phase==0){check(w.isEmptyBlock(x)&&w.isEmptyBlock(y));w.setBlockAndUpdate(x,Blocks.CHEST.defaultBlockState());w.setBlockAndUpdate(y,Blocks.BARREL.defaultBlockState());}
   a=(BaseContainerBlockEntity)w.getBlockEntity(x);b=(BaseContainerBlockEntity)w.getBlockEntity(y);
   if(phase==0){a.setItem(0,new ItemStack(Items.DIAMOND,3));a.setChanged();check(s.saveEverything(false,true,true));finish();return;}
   if(phase>=2){
    step=10;
    check(a.getItem(0).is(Items.DIAMOND)&&a.getItem(0).getCount()==1);
    if(phase>=3)check(b.getItem(0).is(Items.STONE)&&b.getItem(0).getCount()==1);
    if(phase==4){check(lane.status()==ExchangeLane.Status.READY&&lane.recovery().isEmpty());finish();return;}
    check(lane.status()==ExchangeLane.Status.RECOVERY_REQUIRED&&lane.recovery().size()==1);
    var e=lane.recovery().getFirst();var t=e.terms();var observed=state(a,b);
    check(!lane.submit(new ExchangeLane.Request(ExchangeLane.Action.PAYMENT,t,t.player(),null,e.plan(),observed),r->{throw new AssertionError();}));
    var reward=new ExchangeLane.Request(ExchangeLane.Action.REWARD,t,t.player(),null,e.plan(),observed);
    check(lane.submit(reward,r->check(r==null)));
    check(coordinator.recover());check(!coordinator.recover());return;
   }
   port=new Port(actor,a,x,"chest");step=1;propose();return;
  }
  if(step==2){step=20;send("cancel",0);return;}
  if(step==3){check(accepted==0&&a.getItem(0).getCount()==3&&b.isEmpty());System.out.println("WS-DRILL cancellation intact");step=4;propose();return;}
  if(step==5){send("accept",1);send("accept",2);step=6;send("accept",0);send("accept",0);}
 }
}
