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
  final OfferingConversation conversation=new OfferingConversation(this);
  Port(UUID actor,BaseContainerBlockEntity block,BlockPos x,String kind){
   this.block=block;this.kind=kind;pos=new WorldOfferingRepository.Position(x.getX(),x.getY(),x.getZ());
   ctx=new Context(new InteractionIngress.SourceFacts(true,true,true,actor,"Drill","minecraft:overworld",new Object(),new Object()),s.overworld(),this,this,1,1,1,"zeus");
  }
  public long now(){return 1000;}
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
 public void onInitialize(){ServerLifecycleEvents.SERVER_STARTED.register(server->{try{run(server);}catch(Throwable x){x.printStackTrace();Runtime.getRuntime().halt(91);}});}
 static void run(MinecraftServer server)throws Exception{
  s=server;var w=s.overworld();int phase=Integer.getInteger("drill");var dir=Path.of("/data/drill");
  try(var j=new ExchangeJournal(dir,Clock.systemUTC())){
   for(int i=0;i<5;i++){
    var id=new UUID(100,i);var actor=new UUID(200,i);var x=new BlockPos(128+i*4,290,128);var y=x.offset(0,0,3);
    w.getChunkAt(x);boolean chest=i%2==0;var src=chest?Blocks.CHEST.defaultBlockState():Blocks.BARREL.defaultBlockState();var dst=Blocks.BARREL.defaultBlockState();
    if(phase==0){check(w.isEmptyBlock(x)&&w.isEmptyBlock(y));w.setBlockAndUpdate(x,src);w.setBlockAndUpdate(y,dst);}
    var a=(BaseContainerBlockEntity)w.getBlockEntity(x);var b=(BaseContainerBlockEntity)w.getBlockEntity(y);
    if(phase==0){a.setItem(0,new ItemStack(Items.DIAMOND,3));a.setItem(8,new ItemStack(Items.DIRT,5));a.setChanged();
     continue;}
    var observed=state(a,b);check(a.getItem(8).getCount()==5);
    if(phase==1){
     var port=new Port(actor,a,x,chest?"chest":"barrel");
     var cancelled=port.inspect(new UUID(300,i),y).terms();j.propose(cancelled);
     try{j.accept(cancelled,actor,UUID.randomUUID(),Consent.INSPECTION);throw new AssertionError();}catch(IllegalArgumentException expected){}
     check(!j.beginPayment(cancelled,actor,null,null));j.accept(cancelled,actor,UUID.randomUUID(),Consent.EXCHANGE);
     j.cancel(cancelled,actor);check(!j.beginPayment(cancelled,actor,null,null));check(state(a,b).equals(observed));
     var agreement=port.inspect(id,y);var t=agreement.terms();j.propose(t);
     try{j.accept(t,new UUID(999,i),UUID.randomUUID(),Consent.EXCHANGE);throw new AssertionError();}catch(IllegalArgumentException expected){}
     var e=j.accept(t,actor,UUID.randomUUID(),Consent.EXCHANGE);
     System.out.println("WS-DRILL consent and cancellation PASS "+i);
     BaseContainerBlockEntity pa=chest?new ChestBlockEntity(x,src):new BarrelBlockEntity(x,src);var pb=new BarrelBlockEntity(y,dst);
     pa.setItem(0,new ItemStack(Items.DIAMOND));pa.setItem(8,new ItemStack(Items.DIRT,5));pb.setItem(0,new ItemStack(Items.STONE));stamp(pa,e,PAYMENT);stamp(pb,e,REWARD);var after=state(pa,pb);
     var plan=new Plan(new Images(observed.source().hash(),after.source().hash()),new Images(observed.destination().hash(),after.destination().hash()));
     var permit=OfferingExchange.reserve(j,t,actor,PAYMENT,plan,observed);check(permit!=null);
     if(i==4)continue;
     if(i==2){a.removeItem(0,2);a.setChanged();continue;}
     check(permit.pay(agreement,port,current(t),a,b,s.registryAccess(),()->true,()->a.removeItem(0,2)));
     check(!permit.pay(agreement,port,current(t),a,b,s.registryAccess(),()->true,()->{throw new AssertionError();}));
     if(i==3)a.setItem(1,new ItemStack(Items.DIRT));continue;}
    var e=j.get(id);var t=e.terms();check(j.get(new UUID(300,i)).stage()==Stage.CANCELLED);
    check(!j.beginPayment(t,actor,e.plan(),observed));
    if(i>=2){var f=j.reconcile(t,observed);System.out.println("WS-DRILL ambiguity "+i+" "+f);check(f==(i==4?Finding.UNCHANGED:Finding.AMBIGUOUS));check(!j.beginReward(t,actor,observed));continue;}
    check(a.getItem(0).getCount()==1);
    if(phase==2){var f=j.reconcile(t,observed);System.out.println("WS-DRILL paid "+i+" "+f);check(f==Finding.PAYMENT_VERIFIED);var permit=OfferingExchange.reserve(j,t,actor,REWARD,e.plan(),observed);
     check(permit.reward(t,current(t),a,b,s.registryAccess(),()->true,()->b.setItem(0,new ItemStack(Items.STONE))));
     check(!permit.reward(t,current(t),a,b,s.registryAccess(),()->true,()->{throw new AssertionError();}));}
    if(phase==3){check(!j.beginReward(t,actor,observed));var f=j.reconcile(t,observed);System.out.println("WS-DRILL reward "+i+" "+f);check(f==Finding.REWARD_VERIFIED);check(b.getItem(0).getCount()==1);}
    if(phase==4){check(e.stage()==Stage.COMPLETED&&!j.beginReward(t,actor,observed)&&b.getItem(0).getCount()==1);}
   }
   if(phase==0||phase==2)check(s.saveEverything(false,true,true));
   if(phase==1){var a=(BaseContainerBlockEntity)w.getBlockEntity(new BlockPos(144,290,128));check(s.saveEverything(false,true,true));a.removeItem(0,2);stamp(a,j.get(new UUID(100,4)),PAYMENT);}
   System.out.println("WS-DRILL PASS phase="+phase+" pending="+j.recovery().size());System.out.flush();if(phase==1||phase==2)Runtime.getRuntime().halt(70+phase);
  }
 }
}
