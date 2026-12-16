package org.worldspeaker.economy;

import net.minecraft.core.BlockPos;
import net.minecraft.core.RegistryAccess;
import net.minecraft.core.registries.BuiltInRegistries;
import net.minecraft.nbt.NbtIo;
import net.minecraft.util.ProblemReporter;
import net.minecraft.world.item.ItemStack;
import net.minecraft.world.item.Items;
import net.minecraft.world.level.block.Blocks;
import net.minecraft.world.level.block.entity.*;
import net.minecraft.world.level.storage.TagValueInput;
import org.junit.jupiter.api.io.TempDir;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.worldspeaker.bootstrap.OfferingConversation.*;
import java.nio.file.*;
import java.time.Clock;
import java.util.*;
import static org.junit.jupiter.api.Assertions.*;
import static org.worldspeaker.economy.ExchangeJournal.*;
import static org.worldspeaker.economy.ExchangeJournal.Effect.*;
import static org.worldspeaker.economy.OfferingFixture.PLAYER;

/** Real Minecraft block entities with test-only world access, fixed terms and a separate reward barrel. */
class ContainerExchangeTest {
    @TempDir Path temp;
    static final class Port extends OfferingFixture implements WorldOfferingRepository.Access {
        final WorldOfferingRepository.Position pos = new WorldOfferingRepository.Position(1,64,1);
        final String kind;
        BaseContainerBlockEntity source, destination;
        AssessedOffering selected;
        boolean allowed=true;
        Port(String kind) {
            this.kind=kind;
            reset();
            source.setItem(0,new ItemStack(Items.DIAMOND,3));
            source.setItem(8,new ItemStack(Items.DIRT,5));
        }
        void reset() {
            var p=new BlockPos(1,64,1);
            source=kind.equals("chest")?new ChestBlockEntity(p,Blocks.CHEST.defaultBlockState()):new BarrelBlockEntity(p,Blocks.BARREL.defaultBlockState());
            destination=new BarrelBlockEntity(new BlockPos(3,64,1),Blocks.BARREL.defaultBlockState());
        }
        public WorldOfferingRepository.Access repository(Context c){return this;}
        public WorldOfferingRepository.Hit look(){return new WorldOfferingRepository.Hit(pos,true,true);}
        public boolean loaded(WorldOfferingRepository.Position p){return pos.equals(p);}
        public WorldOfferingRepository.Part part(WorldOfferingRepository.Position p){return new WorldOfferingRepository.Part(p,source,kind,27,allowed,false,false,false,null);}
        public ItemStack item(WorldOfferingRepository.Part p,int i){return source.getItem(i);}
        public void assessed(AssessedOffering offering){selected=offering;}
        Terms propose(ExchangeJournal journal) throws Exception {
            addressed("Athena, I have an offering");follow("the "+kind+" I'm looking at");follow("yes");
            assertNull(selected);controller.tick();controller.tick();assertNotNull(selected,messages.toString());
            assertEquals(3,source.getItem(0).getCount());assertTrue(destination.isEmpty());
            var terms=selected.terms(UUID.randomUUID(),System.currentTimeMillis()+30000,"slot0:2 diamonds","barrel:3,64,1:slot0:1 stone");
            assertEquals(kind+":1,64,1",terms.repository());
            assertFalse(selected.current(this,"0".repeat(64)));
            journal.propose(terms);assertFalse(journal.begin(terms,PLAYER,PAYMENT));return terms;
        }
        boolean pay(ExchangeJournal j,Terms t)throws Exception {
            if(!selected.terms(t.transaction(),t.expiresAt(),t.payment(),t.reward()).equals(t)||!selected.current(this,t.catalogueHash())||!destination.isEmpty()||!j.begin(t,PLAYER,PAYMENT))return false;
            var removed=source.removeItem(0,2);assertEquals(2,removed.getCount());assertTrue(removed.is(Items.DIAMOND));return true;
        }
    }
    void save(BaseContainerBlockEntity block,String name)throws Exception {
        NbtIo.write(block.saveWithoutMetadata(RegistryAccess.fromRegistryOfRegistries(BuiltInRegistries.REGISTRY)),temp.resolve(name));
    }
    void load(BaseContainerBlockEntity block,String name)throws Exception {
        block.loadWithComponents(TagValueInput.create(ProblemReporter.DISCARDING,RegistryAccess.fromRegistryOfRegistries(BuiltInRegistries.REGISTRY),NbtIo.read(temp.resolve(name))));
    }
    @ParameterizedTest @ValueSource(strings={"chest","barrel"})
    void recoverSavedEffectsWithoutRepetition(String kind)throws Exception {
        var p=new Port(kind);p.useRealOperator(temp.resolve("operator"));var dir=temp.toRealPath();Terms t;
        try(var j=new ExchangeJournal(dir,Clock.systemUTC())) {
            t=p.propose(j);j.accept(t,PLAYER,UUID.randomUUID(),Consent.EXCHANGE);assertTrue(p.pay(j,t));
            save(p.source,"payment.nbt");save(p.destination,"reward.nbt");
        }
        p.reset();load(p.source,"payment.nbt");load(p.destination,"reward.nbt");
        try(var j=new ExchangeJournal(dir,Clock.systemUTC())) {
            assertEquals(Stage.PAYMENT_INTENT,j.recovery().getFirst().stage());assertFalse(j.begin(t,PLAYER,PAYMENT));
            assertTrue(ItemStack.matches(new ItemStack(Items.DIAMOND,1),p.source.getItem(0)));
            assertTrue(ItemStack.matches(new ItemStack(Items.DIRT,5),p.source.getItem(8)));assertTrue(p.destination.isEmpty());
            j.confirm(t,PAYMENT,"fixture:verified-payment-nbt");assertTrue(j.begin(t,PLAYER,REWARD));
            p.destination.setItem(0,new ItemStack(Items.STONE));save(p.destination,"reward.nbt");
        }
        p.reset();load(p.source,"payment.nbt");load(p.destination,"reward.nbt");
        try(var j=new ExchangeJournal(dir,Clock.systemUTC())) {
            assertEquals(Stage.REWARD_INTENT,j.recovery().getFirst().stage());assertFalse(j.begin(t,PLAYER,REWARD));
            assertTrue(ItemStack.matches(new ItemStack(Items.STONE),p.destination.getItem(0)));
            assertEquals(1,p.source.getItem(0).getCount());assertEquals(5,p.source.getItem(8).getCount());
            j.confirm(t,REWARD,"fixture:verified-reward-nbt");assertTrue(j.recovery().isEmpty());
        }
        try(var j=new ExchangeJournal(dir,Clock.systemUTC())) {
            assertEquals(Stage.COMPLETED,j.get(t.transaction()).stage());assertFalse(j.begin(t,PLAYER,PAYMENT));assertFalse(j.begin(t,PLAYER,REWARD));
        }
    }
    @ParameterizedTest @ValueSource(strings={"cancel","changed","denied","full"})
    void staleOrCancelledCannotCollect(String mode)throws Exception {
        var p=new Port("chest");try(var j=new ExchangeJournal(temp.toRealPath(),Clock.systemUTC())) {
            var t=p.propose(j);j.accept(t,PLAYER,UUID.randomUUID(),Consent.EXCHANGE);
            switch(mode){case "cancel"->j.cancel(t,PLAYER);case "changed"->p.source.removeItem(8,1);case "denied"->p.allowed=false;case "full"->p.destination.setItem(0,new ItemStack(Items.STONE,64));}
            assertFalse(p.pay(j,t));assertEquals(3,p.source.getItem(0).getCount());assertTrue(j.recovery().isEmpty());
        }
    }
}
