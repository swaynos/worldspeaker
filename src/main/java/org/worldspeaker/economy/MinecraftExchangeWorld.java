package org.worldspeaker.economy;

import java.io.IOException;
import java.util.Objects;
import java.util.function.Consumer;
import net.minecraft.server.MinecraftServer;
import net.minecraft.server.level.ServerLevel;
import net.minecraft.world.item.ItemStack;
import net.minecraft.world.level.block.entity.BaseContainerBlockEntity;
import net.minecraft.world.level.block.entity.BlockEntity;
import org.worldspeaker.bootstrap.OfferingConversation;
import static org.worldspeaker.economy.ExchangeJournal.*;
import static org.worldspeaker.economy.ExchangeCoordinator.*;
import static org.worldspeaker.economy.WorldOfferingRepository.*;

/** Only the server policy owner can bind validated terms to immutable slot transitions. */
final class MinecraftExchangeWorld implements ExchangeCoordinator.World {
    record Change(int slot, ItemStack before, ItemStack after) {
        Change { before=before.copy(); after=after.copy(); }
        @Override public ItemStack before() { return before.copy(); }
        @Override public ItemStack after() { return after.copy(); }
        boolean valid(BaseContainerBlockEntity block, Effect effect) {
            if (slot<0 || slot>=block.getContainerSize() || !ItemStack.matches(before,block.getItem(slot))) return false;
            if (effect==Effect.PAYMENT) return !before.isEmpty() && (after.isEmpty() ||
                    ItemStack.isSameItemSameComponents(before,after) && after.getCount()<before.getCount());
            return !after.isEmpty() && block.canPlaceItem(slot,after) && after.getCount()<=block.getMaxStackSize(after) &&
                    (before.isEmpty() || ItemStack.isSameItemSameComponents(before,after) && after.getCount()>before.getCount());
        }
    }
    record Target(Position position, BaseContainerBlockEntity identity, Change change) {}
    record Grant(Terms terms, OfferingConversation.Context actor, Target payment, Target reward) {}
    interface Authority {
        Grant lookup(Terms terms);
        boolean transferAllowed(Grant grant, Effect effect);
        void report(Terms terms, Outcome outcome);
    }
    private final MinecraftServer server;
    private final OfferingConversation.Access access;
    private final Authority authority;
    private final SavedContainers saved=new SavedContainers();
    MinecraftExchangeWorld(MinecraftServer server, OfferingConversation.Access access, Authority authority) {
        this.server=Objects.requireNonNull(server);
        this.access=Objects.requireNonNull(access);
        this.authority=Objects.requireNonNull(authority);
    }
    private static Part checked(Access repo, Target target) {
        if (!repo.loaded(target.position())) return null;
        Part part=repo.part(target.position());
        return part!=null && part.identity()==target.identity() && part.authorized() && !part.locked() &&
                !part.pendingLoot() && !part.obstructed() && part.partner()==null ? part : null;
    }
    private Grant current(Terms t) {
        if (!server.isSameThread()) throw new IllegalStateException("Server thread required");
        var g=authority.lookup(t);
        var actor=access.current(t.player());
        if (g==null || !t.equals(g.terms()) || actor==null || !actor.equals(g.actor()) ||
                !actor.characterId().equals(t.character()) || !actor.source().worldId().equals(t.world())) return null;
        var repo=access.repository(actor);
        var p=g.payment().position();var q=g.reward().position();
        if (p.equals(q) || (p.x()>>4)!=(q.x()>>4) || (p.z()>>4)!=(q.z()>>4) ||
                g.payment().identity()==g.reward().identity()) return null;
        Part source=checked(repo,g.payment());
        if (source==null || !t.repository().equals(source.kind()+":"+p.x()+","+p.y()+","+p.z()) ||
                checked(repo,g.reward())==null) return null;
        return g;
    }
    public Containers resolve(Terms t) {
        var g=current(t);
        return g==null ? null : new Containers(g.payment().identity(),g.reward().identity(),server.registryAccess());
    }
    private Grant require(Terms t, Containers pair, Effect effect) {
        var g=current(t);
        if (g==null || g.payment().identity()!=pair.source() || g.reward().identity()!=pair.destination() ||
                !authority.transferAllowed(g,effect) || !g.reward().change().valid(pair.destination(),Effect.REWARD) ||
                effect==Effect.PAYMENT && !g.payment().change().valid(pair.source(),effect)) return null;
        return g;
    }
    public boolean authorized(Terms t, Containers pair, Effect effect) { return require(t,pair,effect)!=null; }
    private Images predict(Target target, Entry e, Effect effect) throws IOException {
        var block=target.identity();var registry=server.registryAccess();
        var tag=block.saveWithFullMetadata(registry);
        if (!(BlockEntity.loadStatic(block.getBlockPos(),block.getBlockState(),tag,registry)
                instanceof BaseContainerBlockEntity copy) || copy.getLevel()!=null || copy.getType()!=block.getType() ||
                !target.change().valid(copy,effect)) throw new IOException("Invalid prediction");
        copy.setItem(target.change().slot(),target.change().after());
        ContainerReceipts.stamp(copy,e,effect);
        return new Images(ContainerReceipts.capture(block,registry).hash(),ContainerReceipts.capture(copy,registry).hash());
    }
    // Reconstruct only the still-unissued effect. An existing intent is read-only.
    boolean matchesRecovery(Entry entry) throws IOException {
        Grant grant = current(entry.terms());
        if (grant == null || entry.plan() == null || entry.consentEvent() == null || !entry.needsRecovery()) return false;
        if (entry.stage() == Stage.REWARD_INTENT) return true;
        if (!authority.transferAllowed(grant, Effect.REWARD)) return false;
        Entry prediction = new Entry(entry.terms(), Stage.ACCEPTED, entry.consentEvent(), null, null, null);
        return entry.plan().reward().equals(predict(grant.reward(), prediction, Effect.REWARD));
    }
    public Plan predict(Entry e, Containers pair) throws IOException {
        if (e.stage()!=Stage.ACCEPTED) throw new IOException("No consent");
        var g=Objects.requireNonNull(require(e.terms(),pair,Effect.PAYMENT));
        return new Plan(predict(g.payment(),e,Effect.PAYMENT),predict(g.reward(),e,Effect.REWARD));
    }
    public void apply(Terms t, Containers pair, Effect effect) {
        var g=Objects.requireNonNull(require(t,pair,effect));
        var target=effect==Effect.PAYMENT ? g.payment() : g.reward();
        target.identity().setItem(target.change().slot(),target.change().after());
        target.identity().setChanged();
    }
    public void readDurable(Entry entry, Consumer<State> callback) {
        var pair=resolve(entry.terms());
        if (pair==null || !(pair.source().getLevel() instanceof ServerLevel level)) { callback.accept(null); return; }
        saved.begin(level,pair,callback);
    }
    void tick() { saved.tick(); }
    public void report(Terms t, Outcome outcome) { authority.report(t,outcome); }
}
