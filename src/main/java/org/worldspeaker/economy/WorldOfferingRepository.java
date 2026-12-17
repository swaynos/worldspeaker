package org.worldspeaker.economy;

import net.minecraft.world.item.ItemStack;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import java.util.UUID;

/** Server-owned world selection. No Player inventory/menu/carried-item interface exists here. */
public final class WorldOfferingRepository {
    private WorldOfferingRepository() {}
    public record Position(int x, int y, int z) {}
    public record Hit(Position position, boolean visible, boolean reached) {}
    public record Part(Position position, Object identity, String kind, int size,
                       boolean authorized, boolean locked, boolean pendingLoot, boolean obstructed,
                       Position partner) {}
    public interface Access {
        Hit look();
        boolean loaded(Position position);
        Part part(Position position);
        ItemStack item(Part part, int slot);
    }
    public static final class Snapshot {
        private final UUID id = UUID.randomUUID();
        private final List<Part> parts;
        private final List<ItemStack> slots;
        private final int contentsFingerprint;
        private Snapshot(List<Part> parts, List<ItemStack> slots) {
            this.parts = List.copyOf(parts);
            this.slots = slots.stream().map(ItemStack::copy).toList();
            this.contentsFingerprint = ItemStack.hashStackList(this.slots);
        }
        public List<Part> parts() { return parts; }
        public List<ItemStack> items() { return slots.stream().map(ItemStack::copy).toList(); }
        public boolean singleContainer(Object identity) {
            return parts.size() == 1 && parts.getFirst().identity() == identity;
        }
        public UUID id() { return id; }
        public String label() { return parts.size() == 2 ? "double chest" : parts.getFirst().kind(); }
        public String repositoryKey() {
            return label() + ":" + parts.stream().map(part -> {
                Position p = part.position();
                return p.x() + "," + p.y() + "," + p.z();
            }).collect(java.util.stream.Collectors.joining(";"));
        }
        /** Hash of the bounded assessment, never a substitute for exact slot and object checks. */
        public String assessmentHash(UUID player, long revision) {
            try {
                byte[] bytes = request(player, revision).getBytes(java.nio.charset.StandardCharsets.UTF_8);
                return java.util.HexFormat.of().formatHex(java.security.MessageDigest.getInstance("SHA-256").digest(bytes));
            } catch (java.security.NoSuchAlgorithmException impossible) { throw new AssertionError(impossible); }
        }
        public String request(UUID player, long revision) {
            return PlayerAssessmentSnapshot.repository(player, id, revision, slots);
        }
        /** Fast private contents fingerprint PLUS exact slot equality (hash collisions cannot authorize).
         * Never compares only the lossy sanitized assessment representation. */
        public boolean matches(Access access) {
            try {
                Snapshot now = resolve(access);
                if (contentsFingerprint != now.contentsFingerprint || parts.size() != now.parts.size() || slots.size() != now.slots.size()) return false;
                for (int i = 0; i < parts.size(); i++) {
                    Part a = parts.get(i), b = now.parts.get(i);
                    if (a.identity() != b.identity() || !a.position().equals(b.position()) ||
                            !a.kind().equals(b.kind()) || a.size() != b.size() ||
                            !java.util.Objects.equals(a.partner(), b.partner())) return false;
                }
                for (int i = 0; i < slots.size(); i++)
                    if (!ItemStack.matches(slots.get(i), now.slots.get(i))) return false;
                return true;
            } catch (RuntimeException unavailable) { return false; }
        }
    }
    public static Snapshot resolve(Access access) {
        Hit hit = access.look();
        if (hit == null || hit.position() == null || !hit.visible() || !hit.reached()) throw refused();
        Part first = checked(access, hit.position());
        List<Part> parts = new ArrayList<>();
        parts.add(first);
        if (first.partner() != null) {
            if (!first.kind().equals("chest") && !first.kind().equals("trapped chest")) throw refused();
            Part second = checked(access, first.partner());
            if (first.identity() == second.identity() || !first.kind().equals(second.kind()) ||
                    !first.position().equals(second.partner()) || first.size() != 27 || second.size() != 27)
                throw refused();
            parts.add(second);
        }
        parts.sort(Comparator.comparingInt((Part p) -> p.position().x())
                .thenComparingInt(p -> p.position().y()).thenComparingInt(p -> p.position().z()));
        // Every constituent passes every access/lock/loot/topology check before ANY slot read.
        List<ItemStack> slots = new ArrayList<>();
        for (Part part : parts) for (int i = 0; i < part.size(); i++) {
            ItemStack item = access.item(part, i);
            if (item == null) throw refused();
            slots.add(item.copy());
        }
        if (slots.stream().allMatch(ItemStack::isEmpty)) throw refused();
        Snapshot snapshot = new Snapshot(parts, slots);
        snapshot.request(UUID.fromString("00000000-0000-4000-8000-000000000001"), 1); // bounds before retaining
        return snapshot;
    }
    private static Part checked(Access access, Position position) {
        if (!access.loaded(position)) throw refused();
        Part part = access.part(position);
        if (part == null || part.identity() == null || !position.equals(part.position()) ||
                !List.of("chest", "trapped chest", "barrel").contains(part.kind()) ||
                part.size() != 27 || !part.authorized() || part.locked() || part.pendingLoot() || part.obstructed())
            throw refused();
        return part;
    }
    private static IllegalArgumentException refused() { return new IllegalArgumentException("repository unavailable"); }
}
