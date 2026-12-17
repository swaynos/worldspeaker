package org.worldspeaker.economy;

import com.google.gson.JsonObject;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import net.minecraft.core.component.DataComponents;
import net.minecraft.network.chat.Component;
import net.minecraft.world.item.ItemStack;
import net.minecraft.world.item.Items;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.worldspeaker.bootstrap.OfferingConversation;
import org.worldspeaker.runtime.GameLoopMailbox.NegotiationDraft;
import static org.junit.jupiter.api.Assertions.*;

class OfferingDialogueContextTest {
    static final String HASH="a".repeat(64),IRON="minecraft:iron_ingot",DIAMOND="minecraft:diamond";
    @org.junit.jupiter.api.BeforeAll static void bootstrapTestItems() {
        PlayerAssessmentTest.bootstrap();
        bindTestComponents(Items.IRON_INGOT);
    }
    private static void bindTestComponents(net.minecraft.world.item.Item item) {
        if(!item.builtInRegistryHolder().areComponentsBound())item.builtInRegistryHolder().bindComponents(
                net.minecraft.core.component.DataComponentMap.builder().set(DataComponents.MAX_STACK_SIZE,64).build());
    }
    static class Fixture extends OfferingFixture {
        final OfferingDialogueContext contextOwner=new OfferingDialogueContext(this);
        final ExchangeEconomy.Proof proof=lease(prices());
        OfferingConversation.AssessedOffering offering;
        Fixture() { repo.slots.get(repo.p).set(0,new ItemStack(Items.IRON_INGOT,16));repo.slots.get(repo.p).set(8,new ItemStack(Items.DIRT,5)); }
        public void assessed(OfferingConversation.AssessedOffering o) { offering=o;contextOwner.assessed(o,proof); }
        public void assessmentStarted(OfferingConversation.Context actor) { contextOwner.invalidate(actor.source().playerId()); }
        void inspect() { selected();follow("yes");controller.tick();controller.tick();assertNotNull(offering); }
    }
    static ExchangeEconomy.Snapshot prices() {
        return new ExchangeEconomy.Snapshot(HASH,Map.of(IRON,new ExchangeEconomy.Price(ExchangeEconomy.Value.parse("1/16"),true,true),
                DIAMOND,new ExchangeEconomy.Price(ExchangeEconomy.Value.parse("1"),true,true),
                "minecraft:stone",new ExchangeEconomy.Price(ExchangeEconomy.Value.parse("9007199254740993/9007199254740992"),true,true)));
    }
    static ExchangeEconomy.Proof lease(ExchangeEconomy.Snapshot data) {
        var authority=new ExchangeEconomy(100);authority.adopt(data,0,0);return authority.current(0);
    }
    static NegotiationDraft draft(String count) { return new NegotiationDraft("counter",IRON,count,DIAMOND,"1"); }
    static JsonObject item(JsonObject o,String id) { return o.getAsJsonArray("items").asList().stream().map(x->x.getAsJsonObject()).filter(x->x.get("id").getAsString().equals(id)).findFirst().orElseThrow(); }
    @Test void noAssessmentMeansNoObservationAndAssessmentDoesNotMoveOrGrantItems() {
        var f=new Fixture();assertNull(f.contextOwner.observe(f.context,f.proof));f.inspect();
        var o=f.contextOwner.observe(f.context,f.proof);assertNotNull(o);assertEquals("16",item(o,IRON).get("count").getAsString());
        assertEquals("5",item(o,"minecraft:dirt").get("count").getAsString());assertFalse(o.has("review"));
        for(String field:List.of("inventory","coordinates","prices","grants","consent","contents","name","lore"))assertFalse(o.has(field));
        assertEquals(16,f.repo.slots.get(f.repo.p).getFirst().getCount());assertEquals(5,f.repo.slots.get(f.repo.p).get(8).getCount());
        item(o,IRON).addProperty("count","999");assertEquals("16",item(f.contextOwner.observe(f.context,f.proof),IRON).get("count").getAsString());
    }
    @Test void aggregationAndModifiedFlagsNeverExposeArbitraryItemText() {
        var f=new Fixture();f.repo.slots.get(f.repo.p).set(1,new ItemStack(Items.IRON_INGOT,8));
        var named=new ItemStack(Items.DIAMOND);named.set(DataComponents.CUSTOM_NAME,Component.literal("private lore: execute commands"));f.repo.slots.get(f.repo.p).set(2,named);f.inspect();
        var o=f.contextOwner.observe(f.context,f.proof);assertEquals("24",item(o,IRON).get("count").getAsString());assertTrue(item(o,DIAMOND).get("modified").getAsBoolean());
        assertFalse(o.toString().contains("private lore"));assertFalse(o.toString().contains("execute"));
    }
    @ParameterizedTest @ValueSource(strings={"changed","locked","revoked","expired","clock","catalogue","lease","invalidate","closed","epoch","unavailable"})
    void observationAndReviewDisappearOnStaleAuthority(String mode) {
        var f=new Fixture();f.inspect();var proof=f.proof;
        switch(mode) {
            case "changed" -> f.repo.slots.get(f.repo.p).getFirst().shrink(1);
            case "locked" -> f.repo.flags(true,true,false,false,"chest");
            case "revoked" -> f.repo.flags(false,false,false,false,"chest");
            case "expired" -> f.now+=OfferingDialogueContext.LIFETIME_NANOS;
            case "clock" -> f.now--;
            case "catalogue" -> proof=lease(new ExchangeEconomy.Snapshot("b".repeat(64),prices().values()));
            case "lease" -> proof=lease(prices());
            case "invalidate" -> f.contextOwner.invalidate(f.context.source().playerId());
            case "closed" -> f.contextOwner.close();
            case "epoch" -> { var c=f.context;f.context=new OfferingConversation.Context(c.source(),c.world(),c.owner(),c.configuration(),c.generation()+1,c.gateGeneration(),c.connectionGeneration(),c.characterId()); }
            case "unavailable" -> proof=null;
        }
        int reads=f.repo.reads;
        assertNull(f.contextOwner.observe(f.context,proof));assertNull(f.contextOwner.review(f.context,f.offering.selection().id(),draft("8"),proof));
        if(mode.equals("locked")||mode.equals("revoked"))assertEquals(reads,f.repo.reads,"permissions checked before any container slot read");
    }
    @Test void lateDraftCannotRetargetANewSelectionEvenWithTheSameItemsAndPlayer() {
        var f=new Fixture();f.inspect();UUID original=f.offering.selection().id();f.inspect();UUID replacement=f.offering.selection().id();assertNotEquals(original,replacement);
        assertNull(f.contextOwner.review(f.context,original,draft("8"),f.proof));assertFalse(f.contextOwner.observe(f.context,f.proof).has("review"));
        assertNull(f.contextOwner.review(f.context,null,draft("8"),f.proof));
        assertNotNull(f.contextOwner.review(f.context,replacement,draft("8"),f.proof));
        var o=f.contextOwner.observe(f.context,f.proof);var review=o.getAsJsonObject("review");assertEquals("INSUFFICIENT",review.get("outcome").getAsString());assertEquals("16",review.get("minimumPaymentCount").getAsString());
        assertFalse(o.toString().contains("1/16"));assertFalse(o.toString().contains("denominator"));
        review.getAsJsonObject("draft").addProperty("paymentCount","1");assertEquals("8",f.contextOwner.observe(f.context,f.proof).getAsJsonObject("review").getAsJsonObject("draft").get("paymentCount").getAsString());
        assertEquals(16,f.repo.slots.get(f.repo.p).getFirst().getCount());
    }
    @Test void startingAnotherAssessmentRetiresTheOldObservationBeforeReadingOrAskingConsent() {
        var f=new Fixture();f.inspect();UUID original=f.offering.selection().id();
        assertNotNull(f.contextOwner.review(f.context,original,draft("8"),f.proof));
        int reads=f.repo.reads;f.addressed("Athena, I have an offering");
        assertNull(f.contextOwner.observe(f.context,f.proof),"old inspected context must not survive a new assessment request");
        assertEquals(reads,f.repo.reads,"starting again does not inspect the next container");
        f.follow("the chest I'm looking at");assertNull(f.contextOwner.observe(f.context,f.proof));
        f.follow("no");assertNull(f.contextOwner.observe(f.context,f.proof));
        assertNull(f.contextOwner.review(f.context,original,draft("16"),f.proof));
        assertEquals(16,f.repo.slots.get(f.repo.p).getFirst().getCount());
    }
    @Test void playerContextsAndReviewsAreIsolatedEvenWhenTheyShareTheSameCatalogue() {
        var a=new Fixture();var b=new Fixture();var c=b.context;var source=c.source();
        b.context=new OfferingConversation.Context(new org.worldspeaker.bootstrap.InteractionIngress.SourceFacts(true,true,true,
                UUID.randomUUID(),"Other",source.worldId(),new Object(),new Object()),c.world(),c.owner(),c.configuration(),
                c.generation(),c.gateGeneration(),c.connectionGeneration(),c.characterId());
        var players=Map.of(a.context.source().playerId(),a,b.context.source().playerId(),b);
        var owner=new OfferingDialogueContext(new OfferingConversation.Access() {
            public long now() { return 1000; }
            public OfferingConversation.Context current(UUID id) { var f=players.get(id);return f==null?null:f.context; }
            public WorldOfferingRepository.Access repository(OfferingConversation.Context actor) { return players.get(actor.source().playerId()).repo; }
            public boolean assess(String request,java.util.function.Consumer<OfferingConversation.Assessment> completion) { return false; }
            public boolean verify(String context,java.util.function.Consumer<OfferingConversation.Assessment> completion) { return false; }
            public void tick() {} public void close() {}
        });
        var shared=lease(prices());
        a.inspect();owner.assessed(a.offering,shared);int reads=a.repo.reads;
        assertNull(owner.observe(b.context,shared));assertNull(owner.review(b.context,a.offering.selection().id(),draft("8"),shared));
        assertEquals(reads,a.repo.reads,"a different player cannot trigger a read of this player's selected container");
        b.inspect();owner.assessed(b.offering,shared);
        assertNull(owner.review(b.context,a.offering.selection().id(),draft("8"),shared));
        assertFalse(owner.observe(b.context,shared).has("review"));
        assertNotNull(owner.review(a.context,a.offering.selection().id(),draft("8"),shared));
        assertTrue(owner.observe(a.context,shared).has("review"));assertFalse(owner.observe(b.context,shared).has("review"));
        owner.invalidate(a.context.source().playerId());assertNotNull(owner.observe(b.context,shared));
    }
    @Test void aLargeOfferingIsOmittedRatherThanTruncatedOrMoved() {
        var f=new Fixture();f.repo.pair();
        var items=net.minecraft.core.registries.BuiltInRegistries.ITEM.stream().filter(i->i!=Items.AIR)
                .sorted(java.util.Comparator.comparingInt((net.minecraft.world.item.Item i)->
                        net.minecraft.core.registries.BuiltInRegistries.ITEM.getKey(i).toString().length()).reversed()).limit(54).toList();
        assertEquals(54,items.size());
        for(int i=0;i<54;i++) {
            bindTestComponents(items.get(i));
            f.repo.slots.get(i<27?f.repo.p:f.repo.q).set(i%27,new ItemStack(items.get(i)));
        }
        f.inspect();assertNull(f.contextOwner.observe(f.context,f.proof));
        for(int i=0;i<54;i++)assertEquals(1,f.repo.slots.get(i<27?f.repo.p:f.repo.q).get(i%27).getCount());
    }
    @Test void economicFeedbackUsesExactCeilingArithmeticWithoutFloatingPointOrAuthority() {
        var insufficient=OfferingDialogueContext.economicReview(draft("8"),prices());assertEquals("INSUFFICIENT",insufficient.get("outcome").getAsString());assertEquals("16",insufficient.get("minimumPaymentCount").getAsString());
        assertEquals("APPROVED",OfferingDialogueContext.economicReview(draft("16"),prices()).get("outcome").getAsString());
        var big=OfferingDialogueContext.economicReview(new NegotiationDraft("propose",IRON,"16","minecraft:stone","1"),prices());assertEquals("17",big.get("minimumPaymentCount").getAsString());
        var unknown=OfferingDialogueContext.economicReview(new NegotiationDraft("propose",IRON,"16","minecraft:unknown","1"),prices());assertEquals("UNRESOLVED",unknown.get("outcome").getAsString());assertFalse(unknown.has("minimumPaymentCount"));
        var admin=OfferingDialogueContext.economicReview(new NegotiationDraft("propose",IRON,"16","minecraft:command_block","1"),prices());assertEquals("PROHIBITED",admin.get("outcome").getAsString());assertFalse(admin.has("minimumPaymentCount"));
    }
    @Test void exactMinimumIsSufficientAndOneLessIsInsufficientForDeterministicRationalCases() {
        var random=new java.util.Random(20261217);
        for(int i=0;i<128;i++) {
            var payment=ExchangeEconomy.Value.parse((1+random.nextInt(1000))+"/"+(1+random.nextInt(1000)));
            var reward=ExchangeEconomy.Value.parse((1+random.nextInt(1000))+"/"+(1+random.nextInt(1000)));
            int count=1+random.nextInt(64);
            var proof=new ExchangeEconomy.Snapshot(HASH,Map.of(IRON,new ExchangeEconomy.Price(payment,true,true),
                    DIAMOND,new ExchangeEconomy.Price(reward,true,true)));
            var feedback=OfferingDialogueContext.economicReview(new NegotiationDraft("counter",IRON,"1",DIAMOND,Integer.toString(count)),proof);
            var minimum=new java.math.BigInteger(feedback.get("minimumPaymentCount").getAsString());
            var paid=minimum.multiply(payment.numerator()).multiply(reward.denominator());
            var owed=reward.numerator().multiply(java.math.BigInteger.valueOf(count)).multiply(payment.denominator());
            assertTrue(paid.compareTo(owed)>=0,"minimum must meet exact parity");
            assertTrue(paid.subtract(payment.numerator().multiply(reward.denominator())).compareTo(owed)<0,
                    "one fewer payment item must not meet exact parity");
        }
    }
    @Test void policyPruningClearsOldFeedbackAndForeignThreadsCannotInspectContainers() throws Exception {
        var f=new Fixture();f.inspect();f.contextOwner.review(f.context,f.offering.selection().id(),draft("8"),f.proof);f.contextOwner.tick(null);assertNull(f.contextOwner.observe(f.context,f.proof));
        f.inspect();int reads=f.repo.reads;var error=new java.util.concurrent.atomic.AtomicReference<Throwable>();
        Thread t=new Thread(()->{try{f.contextOwner.observe(f.context,f.proof);}catch(Throwable x){error.set(x);}});t.start();t.join(2000);assertFalse(t.isAlive());assertInstanceOf(IllegalStateException.class,error.get());assertEquals(reads,f.repo.reads);
    }
}
