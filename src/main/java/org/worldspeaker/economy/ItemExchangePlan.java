package org.worldspeaker.economy;

import java.util.List;
import net.minecraft.core.registries.BuiltInRegistries;
import net.minecraft.world.item.ItemStack;
import net.minecraft.world.level.block.entity.BaseContainerBlockEntity;
import org.worldspeaker.bootstrap.OfferingConversation;
import org.worldspeaker.runtime.GameLoopMailbox.NegotiationDraft;
import static org.worldspeaker.economy.ExchangeJournal.*;
import static org.worldspeaker.economy.MinecraftExchangeWorld.*;
import static org.worldspeaker.economy.WorldOfferingRepository.*;

/** Resolves hypothetical registry IDs to exact, authorized server-side slot changes. No effects. */
final class ItemExchangePlan {
    record Prepared(OfferingConversation.AssessedOffering selected, ExchangeEconomy.Proof authority,
                    Target payment, Target reward, String paymentText, String rewardText) {
        Grant bind(Terms terms, OfferingConversation.Context actor, OfferingConversation.Access access,
                   ExchangeEconomy.Proof currentAuthority) {
            if (authority!=currentAuthority || !actor.equals(selected.context()) || !selected.current(access, authority.context()) ||
                    !selected.terms(terms.transaction(), terms.expiresAt(), paymentText, rewardText).equals(terms))
                return null;
            return new Grant(terms, actor, payment, reward);
        }
    }
    private ItemExchangePlan() {}

    static Prepared prepare(OfferingConversation.AssessedOffering selected, OfferingConversation.Context actor,
                            OfferingConversation.Access access, NegotiationDraft draft, ExchangeEconomy.Proof authority) {
        var proof=authority==null?null:authority.snapshot();
        if (selected == null || actor == null || draft == null || proof == null ||
                !actor.equals(selected.context()) || !selected.current(access, authority.context()) ||
                selected.selection().parts().size() != 1) return null;
        int paymentCount = Integer.parseInt(draft.paymentCount()), rewardCount = Integer.parseInt(draft.rewardCount());
        ItemStack requested = plain(draft.reward(), rewardCount);
        if (requested == null || proof.assess(List.of(new ExchangeEconomy.Amount(draft.payment(), paymentCount)),
                List.of(new ExchangeEconomy.Amount(draft.reward(), rewardCount))) != ExchangeEconomy.Outcome.APPROVED) return null;
        var source = selected.selection().parts().getFirst();
        if (!(source.identity() instanceof BaseContainerBlockEntity block)) return null;
        var repository = access.repository(actor);
        if (!usable(repository, source.position(), block)) return null;
        var slots = selected.selection().items();
        Target payment = null;
        for (int slot = 0; slot < slots.size(); slot++) {
            ItemStack before = slots.get(slot);
            if (!before.isEmpty() && before.getComponentsPatch().isEmpty() &&
                    BuiltInRegistries.ITEM.getKey(before.getItem()).toString().equals(draft.payment()) &&
                    before.getCount() >= paymentCount) {
                var after = before.copy();
                after.shrink(paymentCount);
                payment = new Target(source.position(), block, new Change(slot, before, after));
                break;
            }
        }
        if (payment == null) return null;
        // A destination is proposed by the server, not a model coordinate. Exact location is
        // disclosed in the agreement and separately accepted by the authenticated player.
        Target reward = destination(repository, source.position(), requested);
        if (reward == null) return null;
        String paymentText = draft.payment() + " " + paymentCount + " slot " + payment.change().slot();
        Position p = reward.position();
        String rewardText = draft.reward() + " " + rewardCount + " at " + p.x() + "," + p.y() + "," + p.z() +
                " slot " + reward.change().slot();
        if (paymentText.length() > 100 || rewardText.length() > 100) return null;
        return new Prepared(selected, authority, payment, reward, paymentText, rewardText);
    }

    /** Reconstruct only for the policy owner's exact outstanding durable entry. Never authorizes payment. */
    static Grant recover(Terms terms, OfferingConversation.Context actor, OfferingConversation.Access access,
                         ExchangeEconomy.Snapshot proof) {
        try {
            if (!terms.catalogueHash().equals(proof.context()) || !actor.equals(access.current(terms.player()))) return null;
            String[] payment=terms.payment().split(" "), reward=terms.reward().split(" ");
            if (payment.length!=4 || !payment[2].equals("slot") || reward.length!=6 ||
                    !reward[2].equals("at") || !reward[4].equals("slot")) return null;
            int payCount=number(payment[1]), paySlot=number(payment[3]), rewardCount=number(reward[1]), rewardSlot=number(reward[5]);
            ItemStack promised=plain(reward[0],rewardCount);
            if (promised==null || plain(payment[0],payCount)==null ||
                    proof.assess(List.of(new ExchangeEconomy.Amount(payment[0],payCount)),
                            List.of(new ExchangeEconomy.Amount(reward[0],rewardCount)))!=ExchangeEconomy.Outcome.APPROVED) return null;
            int separator=terms.repository().indexOf(':');
            if (separator<1) return null;
            Position p=position(terms.repository().substring(separator+1)), q=position(reward[3]);
            var repository=access.repository(actor);
            if (!repository.loaded(p) || !repository.loaded(q)) return null;
            var source=repository.part(p); var destination=repository.part(q);
            if (source==null || destination==null ||
                    !(source.identity() instanceof BaseContainerBlockEntity a) ||
                    !(destination.identity() instanceof BaseContainerBlockEntity b) ||
                    !source.kind().equals(terms.repository().substring(0,separator)) ||
                    !usable(repository,p,a) || !usable(repository,q,b) ||
                    paySlot<0 || paySlot>=source.size() || rewardSlot<0 || rewardSlot>=destination.size()) return null;
            var payBefore=repository.item(source,paySlot).copy();
            var payAfter=payBefore.copy();
            payAfter.shrink(Math.min(payCount,payBefore.getCount()));
            var rewardBefore=repository.item(destination,rewardSlot).copy();
            if (!rewardBefore.isEmpty() && !ItemStack.isSameItemSameComponents(rewardBefore,promised)) return null;
            var rewardAfter=promised.copy();
            if (!rewardBefore.isEmpty()) rewardAfter.grow(rewardBefore.getCount());
            return new Grant(terms,actor,new Target(p,a,new Change(paySlot,payBefore,payAfter)),
                    new Target(q,b,new Change(rewardSlot,rewardBefore,rewardAfter)));
        } catch (RuntimeException malformed) { return null; }
    }
    private static int number(String token) {
        int value=Integer.parseInt(token);
        if (!Integer.toString(value).equals(token)) throw new IllegalArgumentException("Noncanonical count");
        return value;
    }
    private static Position position(String token) {
        String[] coordinates=token.split(",");
        if (coordinates.length!=3) throw new IllegalArgumentException("Invalid position");
        return new Position(number(coordinates[0]),number(coordinates[1]),number(coordinates[2]));
    }

    private static Target destination(Access repository, Position source, ItemStack requested) {
        int[][] offsets = {{-1,0,0},{0,-1,0},{0,0,-1},{0,0,1},{0,1,0},{1,0,0}};
        for (int[] delta : offsets) {
            Position p = new Position(source.x()+delta[0], source.y()+delta[1], source.z()+delta[2]);
            if ((source.x()>>4)!=(p.x()>>4) || (source.z()>>4)!=(p.z()>>4) || !repository.loaded(p)) continue;
            Part part = repository.part(p);
            if (part == null || !(part.identity() instanceof BaseContainerBlockEntity block) || !usable(repository,p,block)) continue;
            for (int slot = 0; slot < part.size(); slot++) {
                var before = repository.item(part,slot).copy();
                if (!before.isEmpty() && !ItemStack.isSameItemSameComponents(before,requested)) continue;
                var after = requested.copy();
                if (!before.isEmpty()) after.grow(before.getCount());
                if (after.getCount()>after.getMaxStackSize() || !block.canPlaceItem(slot,after)) continue;
                return new Target(p,block,new Change(slot,before,after));
            }
        }
        return null;
    }
    static boolean usable(Access repository, Position p, BaseContainerBlockEntity identity) {
        if (!repository.loaded(p)) return false;
        Part part = repository.part(p);
        return part != null && part.position().equals(p) && part.identity()==identity &&
                List.of("chest","barrel","trapped chest").contains(part.kind()) && part.size()==27 &&
                part.authorized() && !part.locked() && !part.pendingLoot() && !part.obstructed() && part.partner()==null;
    }
    private static ItemStack plain(String id, int count) {
        if (count < 1) return null;
        for (var item : BuiltInRegistries.ITEM) if (BuiltInRegistries.ITEM.getKey(item).toString().equals(id)) {
            var stack = new ItemStack(item,count);
            return !stack.isEmpty() && count<=stack.getMaxStackSize() && stack.getComponentsPatch().isEmpty() ? stack : null;
        }
        return null;
    }
}
