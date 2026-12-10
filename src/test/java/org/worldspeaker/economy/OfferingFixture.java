package org.worldspeaker.economy;

import org.worldspeaker.bootstrap.OfferingConversation;
import org.worldspeaker.bootstrap.InteractionIngress;
import net.minecraft.world.item.ItemStack;
import net.minecraft.world.item.Items;
import java.util.*;
import java.util.function.Consumer;

/** Fake world ports, never a Minecraft server/client/world. No inventory API is offered. */
public class OfferingFixture implements OfferingConversation.Access {
    public static final UUID PLAYER = UUID.fromString("00000000-0000-4000-8000-000000000001");
    public long now = 1000;
    public OfferingConversation.Context context;
    public final Repository repo = new Repository();
    public final List<String> messages = new ArrayList<>();
    public final ArrayDeque<Runnable> jobs = new ArrayDeque<>();
    public boolean publish = true, available = true;
    public String request;
    private String realCommand, realRoot;
    public OfferingConversation.Assessment result = new OfferingConversation.Assessment("VALUED", "a".repeat(64));
    public OfferingConversation.Assessment verification = result;
    public final OfferingConversation controller = new OfferingConversation(this);
    public OfferingFixture() { this(new InteractionIngress.SourceFacts(true, true, true, PLAYER, "Player", "minecraft:overworld", new Object(), new Object())); }
    public OfferingFixture(InteractionIngress.SourceFacts source) {
        PlayerAssessmentTest.bootstrap();
        context = new OfferingConversation.Context(source, new Object(), new Object(), new Object(), 1, 1, 1, "deity");
        repo.slots.get(repo.p).set(0, new ItemStack(Items.DIAMOND));
    }
    /** Public fixture only: runs the actual operator CLI, never reads a live/private economy. */
    public void useRealOperator(java.nio.file.Path root) throws Exception {
        var setup = new ProcessBuilder("node", java.nio.file.Path.of("economy/test/prepare-player-runtime.mjs").toAbsolutePath().toString(), root.toString())
                .redirectErrorStream(true).start();
        if (!setup.waitFor(15,java.util.concurrent.TimeUnit.SECONDS) || setup.exitValue()!=0) throw new AssertionError("public economy fixture failed");
        var node = new ProcessBuilder("node","-p","process.execPath").start();
        if (!node.waitFor(3,java.util.concurrent.TimeUnit.SECONDS) || node.exitValue()!=0) throw new AssertionError("node path unavailable");
        String executable = new String(node.getInputStream().readAllBytes(),java.nio.charset.StandardCharsets.UTF_8).strip();
        var script = root.resolve("public-test-operator.sh");
        java.nio.file.Files.writeString(script,"#!/bin/sh\nexec \""+executable+"\" \""+java.nio.file.Path.of("economy/src/operator.mjs").toAbsolutePath()+"\" \"$@\"\n");
        java.nio.file.Files.setPosixFilePermissions(script,java.nio.file.attribute.PosixFilePermissions.fromString("rwx------"));
        realCommand=script.toString();realRoot=root.toString();
    }
    @Override public long now() { return now; }
    @Override public OfferingConversation.Context current(UUID player) { return context != null && context.source().playerId().equals(player) ? context : null; }
    @Override public WorldOfferingRepository.Access repository(OfferingConversation.Context c) { return repo; }
    @Override public boolean assess(String request, Consumer<OfferingConversation.Assessment> completion) {
        this.request = request; if (!available) return false;
        jobs.add(() -> completion.accept(realCommand == null ? result : RepositoryAssessmentBridge.invoke(realCommand,realRoot,request,false,8000))); return true;
    }
    @Override public boolean verify(String context, Consumer<OfferingConversation.Assessment> completion) {
        if (!available) return false;
        jobs.add(() -> completion.accept(realCommand == null ? verification : RepositoryAssessmentBridge.invoke(realCommand,realRoot,
                "{\"schemaVersion\":2,\"context\":\""+context+"\"}",true,8000))); return true;
    }
    @Override public void tick() { if (!jobs.isEmpty()) jobs.remove().run(); }
    @Override public void close() { jobs.clear(); }
    public boolean send(String text) { if (publish) messages.add(text); return publish; }
    public void addressed(String text) {
        controller.accept(context, text, true, "Athena", List.of("Owl"),
                InteractionIngress.Captured.capture(() -> now, InteractionIngress.Origin.NATURAL_ADDRESS), this::send);
    }
    public void follow(String text) {
        var anchor = controller.contextual(context, text, now);
        if (anchor == null) throw new AssertionError("no offering anchor for " + text);
        controller.accept(context, text, false, "Athena", List.of("Owl"),
                InteractionIngress.Captured.capture(() -> now, InteractionIngress.Origin.NATURAL_ADDRESS)
                        .asFollowup(anchor.conversationId(), anchor.replyToMessageId()), this::send);
    }
    public void selected() { addressed("Athena, I have an offering"); follow("the chest I'm looking at"); }
    public static class Repository implements WorldOfferingRepository.Access {
        public final WorldOfferingRepository.Position p = new WorldOfferingRepository.Position(0, 64, 0);
        public final WorldOfferingRepository.Position q = new WorldOfferingRepository.Position(1, 64, 0);
        public final Map<WorldOfferingRepository.Position, WorldOfferingRepository.Part> parts = new HashMap<>();
        public final Map<WorldOfferingRepository.Position, List<ItemStack>> slots = new HashMap<>();
        public boolean loaded = true, reached = true, visible = true;
        public int reads;
        public Repository() {
            parts.put(p, new WorldOfferingRepository.Part(p, new Object(), "chest", 27, true, false, false, false, null));
            slots.put(p, new ArrayList<>(Collections.nCopies(27, ItemStack.EMPTY)));
        }
        public void flags(boolean authorized, boolean locked, boolean loot, boolean obstructed, String kind) {
            var a = parts.get(p);
            parts.put(p, new WorldOfferingRepository.Part(p, a.identity(), kind, 27, authorized, locked, loot, obstructed, a.partner()));
        }
        public void pair() {
            var a = parts.get(p);
            parts.put(p, new WorldOfferingRepository.Part(p,a.identity(),"chest",27,true,false,false,false,q));
            parts.put(q, new WorldOfferingRepository.Part(q,new Object(),"chest",27,true,false,false,false,p));
            slots.put(q, new ArrayList<>(Collections.nCopies(27, ItemStack.EMPTY)));
        }
        @Override public WorldOfferingRepository.Hit look() { return new WorldOfferingRepository.Hit(p, visible, reached); }
        @Override public boolean loaded(WorldOfferingRepository.Position position) { return loaded && parts.containsKey(position); }
        @Override public WorldOfferingRepository.Part part(WorldOfferingRepository.Position position) { return parts.get(position); }
        @Override public ItemStack item(WorldOfferingRepository.Part part, int slot) { reads++; return slots.get(part.position()).get(slot); }
    }
}
