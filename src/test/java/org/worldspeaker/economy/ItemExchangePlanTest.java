package org.worldspeaker.economy;

import java.util.List;
import java.util.Map;
import java.util.UUID;
import net.minecraft.core.BlockPos;
import net.minecraft.world.item.ItemStack;
import net.minecraft.world.item.Items;
import net.minecraft.world.level.block.Blocks;
import net.minecraft.world.level.block.entity.*;
import org.junit.jupiter.api.Test;
import org.worldspeaker.bootstrap.OfferingConversation;
import org.worldspeaker.runtime.GameLoopMailbox.NegotiationDraft;
import static org.junit.jupiter.api.Assertions.*;
import static org.worldspeaker.economy.WorldOfferingRepository.*;

class ItemExchangePlanTest {
    static final String DIAMOND="minecraft:diamond", STONE="minecraft:stone", HASH="a".repeat(64);
    static final class Port extends OfferingFixture implements Access {
        final Position p = new Position(1,64,1), q = new Position(2,64,1);
        final BaseContainerBlockEntity source = new BarrelBlockEntity(new BlockPos(1,64,1),Blocks.BARREL.defaultBlockState());
        final BaseContainerBlockEntity target = new BarrelBlockEntity(new BlockPos(2,64,1),Blocks.BARREL.defaultBlockState());
        boolean destinationAllowed = true;
        OfferingConversation.AssessedOffering selected;
        Port() {
            source.setItem(0,new ItemStack(Items.DIAMOND,3));
            source.setItem(8,new ItemStack(Items.DIRT,5));
        }
        public Access repository(OfferingConversation.Context context) { return this; }
        public Hit look() { return new Hit(p,true,true); }
        public boolean loaded(Position pos) { return pos.equals(p)||pos.equals(q); }
        public Part part(Position pos) {
            return new Part(pos,pos.equals(p)?source:target,"barrel",27,pos.equals(p)||destinationAllowed,false,false,false,null);
        }
        public ItemStack item(Part part,int slot) { return ((BaseContainerBlockEntity)part.identity()).getItem(slot); }
        public void assessed(OfferingConversation.AssessedOffering offering) { selected=offering; }
        void inspect() {
            addressed("Athena, I have an offering");follow("the barrel I'm looking at");follow("yes");
            controller.tick();controller.tick();assertNotNull(selected);
        }
    }
    static ExchangeEconomy.Snapshot prices(boolean reward) {
        return new ExchangeEconomy.Snapshot(HASH,Map.of(
                DIAMOND,new ExchangeEconomy.Price(ExchangeEconomy.Value.parse("1"),true,reward),
                STONE,new ExchangeEconomy.Price(ExchangeEconomy.Value.parse("1/3"),true,reward)));
    }
    static ExchangeEconomy.Proof proof(ExchangeEconomy.Snapshot data) {
        var authority=new ExchangeEconomy(100);authority.adopt(data,0,0);return authority.current(0);
    }
    static NegotiationDraft draft() { return new NegotiationDraft("propose",DIAMOND,"2",STONE,"1"); }
    @Test void nonbindingDraftBecomesExactServerPlanButMovesNothingAndRequiresMatchingTerms() {
        var p=new Port();p.inspect();
        var prepared=ItemExchangePlan.prepare(p.selected,p.context,p,draft(),proof(prices(true)));
        assertNotNull(prepared);
        assertEquals(0,prepared.payment().change().slot());
        assertEquals(3,prepared.payment().change().before().getCount());
        assertEquals(1,prepared.payment().change().after().getCount());
        assertEquals(p.q,prepared.reward().position());
        assertEquals("minecraft:diamond 2 slot 0",prepared.paymentText());
        assertEquals("minecraft:stone 1 at 2,64,1 slot 0",prepared.rewardText());
        assertEquals(3,p.source.getItem(0).getCount());assertTrue(p.target.isEmpty());
        var terms=p.selected.terms(UUID.randomUUID(),System.currentTimeMillis()+30000,prepared.paymentText(),prepared.rewardText());
        assertNotNull(prepared.bind(terms,p.context,p,prepared.authority()));
        var altered=p.selected.terms(terms.transaction(),terms.expiresAt(),prepared.paymentText(),"minecraft:stone 2 at 2,64,1 slot 0");
        assertNull(prepared.bind(altered,p.context,p,prepared.authority()));
        prepared.payment().change().before().setCount(50);
        assertEquals(3,prepared.payment().change().before().getCount());
    }
    @Test void unknownOverstackedUnderpricedAndProhibitedDraftsNeverProduceAuthority() {
        var p=new Port();p.inspect();
        for(var draft:List.of(new NegotiationDraft("propose",DIAMOND,"2","minecraft:unknown","1"),
                new NegotiationDraft("propose",DIAMOND,"2",STONE,"65"),
                new NegotiationDraft("propose",STONE,"1",DIAMOND,"1"),
                new NegotiationDraft("propose",DIAMOND,"4",STONE,"1")))
            assertNull(ItemExchangePlan.prepare(p.selected,p.context,p,draft,proof(prices(true))));
        assertNull(ItemExchangePlan.prepare(p.selected,p.context,p,draft(),proof(prices(false))));
        assertNull(ItemExchangePlan.prepare(p.selected,p.context,p,draft(),
                proof(new ExchangeEconomy.Snapshot("b".repeat(64),prices(true).values()))));
        assertTrue(p.target.isEmpty());assertEquals(3,p.source.getItem(0).getCount());
    }
    @Test void changedOfferingRevokedDestinationAndFullDestinationCannotCollect() {
        var p=new Port();p.inspect();
        p.destinationAllowed=false;
        assertNull(ItemExchangePlan.prepare(p.selected,p.context,p,draft(),proof(prices(true))));
        p.destinationAllowed=true;
        for(int i=0;i<27;i++)p.target.setItem(i,new ItemStack(Items.STONE,64));
        assertNull(ItemExchangePlan.prepare(p.selected,p.context,p,draft(),proof(prices(true))));
        p.target.clearContent();
        p.source.getItem(8).shrink(1);
        assertNull(ItemExchangePlan.prepare(p.selected,p.context,p,draft(),proof(prices(true))));
        assertEquals(3,p.source.getItem(0).getCount());
    }
    @Test void anUnpaidPlanCannotBindAfterAnUnavailableIntervalEvenWhenPricesAreIdentical() {
        var p=new Port();p.inspect();var authority=new ExchangeEconomy(100);var data=prices(true);
        authority.adopt(data,10,10);var original=authority.current(10);
        var prepared=ItemExchangePlan.prepare(p.selected,p.context,p,draft(),original);assertNotNull(prepared);
        var terms=p.selected.terms(UUID.randomUUID(),System.currentTimeMillis()+30000,prepared.paymentText(),prepared.rewardText());
        authority.adopt(null,20,20);authority.adopt(data,30,30);
        assertFalse(authority.authorizes(original,30));assertNotSame(original,authority.current(30));
        assertNull(prepared.bind(terms,p.context,p,authority.current(30)));
        assertEquals(3,p.source.getItem(0).getCount());assertTrue(p.target.isEmpty());
    }

}
