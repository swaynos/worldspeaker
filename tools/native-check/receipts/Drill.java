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
import static org.worldspeaker.economy.ExchangeJournal.*;
import static org.worldspeaker.economy.ExchangeJournal.Effect.*;
import static org.worldspeaker.economy.ContainerReceipts.*;
public class Drill implements ModInitializer {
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
     var t=new Terms(id,actor,UUID.randomUUID(),1,System.currentTimeMillis()+3600000,"overworld","fixture",x.toString(),capture(a,s.registryAccess()).hash(),"a".repeat(64),"2 diamonds",y+" 1 stone");j.propose(t);j.accept(t,actor,UUID.randomUUID(),Consent.EXCHANGE);continue;}
    var e=j.get(id);var t=e.terms();var observed=state(a,b);check(a.getItem(8).getCount()==5);
    if(phase==1){BaseContainerBlockEntity pa=chest?new ChestBlockEntity(x,src):new BarrelBlockEntity(x,src);var pb=new BarrelBlockEntity(y,dst);
     pa.setItem(0,new ItemStack(Items.DIAMOND));pa.setItem(8,new ItemStack(Items.DIRT,5));pb.setItem(0,new ItemStack(Items.STONE));stamp(pa,e,PAYMENT);stamp(pb,e,REWARD);var after=state(pa,pb);
     check(t.contentsHash().equals(observed.source().hash()));var plan=new Plan(new Images(t.contentsHash(),after.source().hash()),new Images(observed.destination().hash(),after.destination().hash()));check(j.beginPayment(t,actor,plan,observed));
     if(i==4)continue;a.removeItem(0,2);if(i!=2)stamp(a,j.get(id),PAYMENT);if(i==3)a.setItem(1,new ItemStack(Items.DIRT));a.setChanged();
     if(i<2)check(state(a,b).source().equals(after.source()));continue;}
    check(!j.beginPayment(t,actor,e.plan(),observed));
    if(i>=2){var f=j.reconcile(t,observed);System.out.println("WS-DRILL ambiguity "+i+" "+f);check(f==(i==4?Finding.UNCHANGED:Finding.AMBIGUOUS));check(!j.beginReward(t,actor,observed));continue;}
    check(a.getItem(0).getCount()==1);
    if(phase==2){var f=j.reconcile(t,observed);System.out.println("WS-DRILL paid "+i+" "+f);check(f==Finding.PAYMENT_VERIFIED);check(j.beginReward(t,actor,observed));b.setItem(0,new ItemStack(Items.STONE));stamp(b,j.get(id),REWARD);}
    if(phase==3){check(!j.beginReward(t,actor,observed));var f=j.reconcile(t,observed);System.out.println("WS-DRILL reward "+i+" "+f);check(f==Finding.REWARD_VERIFIED);check(b.getItem(0).getCount()==1);}
    if(phase==4){check(e.stage()==Stage.COMPLETED&&!j.beginReward(t,actor,observed)&&b.getItem(0).getCount()==1);}
   }
   if(phase==0||phase==2)check(s.saveEverything(false,true,true));
   if(phase==1){var a=(BaseContainerBlockEntity)w.getBlockEntity(new BlockPos(144,290,128));check(s.saveEverything(false,true,true));a.removeItem(0,2);stamp(a,j.get(new UUID(100,4)),PAYMENT);}
   System.out.println("WS-DRILL PASS phase="+phase+" pending="+j.recovery().size());System.out.flush();if(phase==1||phase==2)Runtime.getRuntime().halt(70+phase);
  }
 }
}
