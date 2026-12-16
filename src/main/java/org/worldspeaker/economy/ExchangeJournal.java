package org.worldspeaker.economy;

import java.io.*;
import java.nio.ByteBuffer;
import java.nio.channels.FileChannel;
import java.nio.channels.FileLock;
import java.nio.file.*;
import java.nio.file.attribute.PosixFilePermissions;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.time.Clock;
import java.util.*;
import static java.nio.file.StandardOpenOption.*;

/** Single Minecraft owner, off the tick thread. No world mutation or automatic replay.
 * The caller must authenticate the actor and revalidate the selected world state before each effect.
 * Treat any I/O failure as an unknown outcome. Only a new intent grants a one-shot permit.
 */
public final class ExchangeJournal implements AutoCloseable {
    public enum Stage { PROPOSED, ACCEPTED, CANCELLED, PAYMENT_INTENT, PAID, REWARD_INTENT, COMPLETED }
    public enum Consent { INSPECTION, EXCHANGE }
    public enum Effect { PAYMENT, REWARD }
    public record Terms(UUID transaction, UUID player, UUID selection, long revision, long expiresAt,
                        String world, String character, String repository, String contentsHash,
                        String catalogueHash, String payment, String reward) {
        public Terms {
            Objects.requireNonNull(transaction); Objects.requireNonNull(player); Objects.requireNonNull(selection);
            if (revision < 1 || expiresAt < 1) throw new IllegalArgumentException("Invalid revision or expiry");
            for (String value : List.of(world, character, repository, payment, reward)) validate(value);
            for (String hash : List.of(contentsHash, catalogueHash))
                if (!hash.matches("[a-f0-9]{64}")) throw new IllegalArgumentException("Invalid fingerprint");
        }
    }
    public record Entry(Terms terms, Stage stage, UUID consentEvent, String paymentReceipt, String rewardReceipt) {
        public boolean needsRecovery() {
            return stage == Stage.PAYMENT_INTENT || stage == Stage.PAID || stage == Stage.REWARD_INTENT;
        }
    }
    private final Path directory;
    private final Clock clock;
    private final FileChannel lockChannel;
    private final FileLock lock;
    private final Map<UUID, Entry> entries = new HashMap<>();
    private boolean failed;

    public ExchangeJournal(Path directory, Clock clock) throws IOException {
        this.clock = Objects.requireNonNull(clock);
        this.directory = directory.toRealPath();
        if (!this.directory.equals(directory.toAbsolutePath()) ||
                !Files.getPosixFilePermissions(directory).equals(PosixFilePermissions.fromString("rwx------")))
            throw new IOException("Require private journal directory");
        lockChannel = FileChannel.open(directory.resolve(".owner"), CREATE, WRITE, LinkOption.NOFOLLOW_LINKS);
        try {
            lock = lockChannel.tryLock();
            if (lock == null) throw new IOException("Journal already owned");
            try (var paths = Files.newDirectoryStream(directory, "*.exchange")) {
                for (Path path : paths) {
                    Entry entry = read(path);
                    UUID id = entry.terms.transaction;
                    if (!path.toAbsolutePath().equals(file(id)) || entries.put(id, entry) != null)
                        throw new IOException("Exchange identity mismatch");
                }
            }
        } catch (IOException | RuntimeException e) { lockChannel.close(); throw e; }
    }
    private static void validate(String value) {
        if (value.isBlank() || value.length() > 4096 || value.chars().anyMatch(Character::isISOControl))
            throw new IllegalArgumentException("Invalid exchange data");
    }
    private void check() {
        if (failed || !lock.isValid()) throw new IllegalStateException("Journal unavailable");
    }
    public synchronized List<Entry> recovery() {
        check(); return entries.values().stream().filter(Entry::needsRecovery).toList();
    }
    public synchronized Entry get(UUID id) { check(); return Objects.requireNonNull(entries.get(id), "Unknown exchange"); }
    private Entry match(Terms terms, UUID actor) {
        Entry e = get(terms.transaction);
        if (!terms.player.equals(actor) || !terms.equals(e.terms)) throw new IllegalArgumentException("Stale or foreign terms");
        return e;
    }
    private void current(Terms terms) {
        if (clock.millis() >= terms.expiresAt) throw new IllegalStateException("Expired exchange");
    }
    public synchronized Entry propose(Terms terms) throws IOException {
        check(); Entry old = entries.get(terms.transaction);
        if (old != null) {
            if (old.terms.equals(terms)) return old;
            if (old.stage != Stage.PROPOSED && old.stage != Stage.ACCEPTED ||
                    !old.terms.player.equals(terms.player) || old.terms.revision >= terms.revision)
                throw new IllegalStateException("Cannot replace terms");
        }
        current(terms);
        return save(new Entry(terms, Stage.PROPOSED, null, null, null));
    }
    public synchronized Entry accept(Terms terms, UUID actor, UUID event, Consent consent) throws IOException {
        Entry e = match(terms, actor);
        if (consent != Consent.EXCHANGE || event == null) throw new IllegalArgumentException("Explicit exchange consent required");
        if (event.equals(e.consentEvent)) return e;
        if (e.stage != Stage.PROPOSED) throw new IllegalStateException("Not proposed");
        current(terms);
        // Reserve the authenticated event before admission. If interrupted here, require a fresh confirmation.
        try (var marker = FileChannel.open(directory.resolve(event + ".consent"), CREATE_NEW, WRITE)) {
            marker.force(true);
        } catch (FileAlreadyExistsException replay) { throw new IllegalStateException("Consent already used"); }
        try (var dir = FileChannel.open(directory, READ)) { dir.force(true); }
        return save(new Entry(terms, Stage.ACCEPTED, event, null, null));
    }
    public synchronized Entry cancel(Terms terms, UUID actor) throws IOException {
        Entry e = match(terms, actor);
        if (e.stage == Stage.CANCELLED) return e;
        if (e.stage != Stage.PROPOSED && e.stage != Stage.ACCEPTED) throw new IllegalStateException("Check outstanding effects");
        return save(new Entry(terms, Stage.CANCELLED, e.consentEvent, null, null));
    }
    /** Never returns true for an existing intent, including after process restart. */
    public synchronized boolean begin(Terms terms, UUID actor, Effect effect) throws IOException {
        Entry e = match(terms, actor);
        boolean payment = Objects.requireNonNull(effect) == Effect.PAYMENT;
        if (e.stage != (payment ? Stage.ACCEPTED : Stage.PAID)) return false;
        if (payment) current(terms);
        save(new Entry(terms, payment ? Stage.PAYMENT_INTENT : Stage.REWARD_INTENT, e.consentEvent, e.paymentReceipt, null));
        return true;
    }
    /** Only the authoritative world verifier may supply a durable, effect-specific receipt. */
    public synchronized Entry confirm(Terms terms, Effect effect, String receipt) throws IOException {
        Entry e = match(terms, terms.player); validate(receipt);
        boolean payment = Objects.requireNonNull(effect) == Effect.PAYMENT;
        if (receipt.equals(payment ? e.paymentReceipt : e.rewardReceipt)) return e;
        if (e.stage != (payment ? Stage.PAYMENT_INTENT : Stage.REWARD_INTENT)) throw new IllegalStateException("Unexpected receipt");
        return save(new Entry(terms, payment ? Stage.PAID : Stage.COMPLETED, e.consentEvent,
                payment ? receipt : e.paymentReceipt, payment ? null : receipt));
    }
    private Path file(UUID id) { return directory.resolve(id + ".exchange"); }
    private static byte[] digest(byte[] bytes) {
        try { return MessageDigest.getInstance("SHA-256").digest(bytes); }
        catch (NoSuchAlgorithmException e) { throw new AssertionError(e); }
    }
    private Entry save(Entry e) throws IOException {
        check(); Terms t = e.terms;
        var bytes = new ByteArrayOutputStream();
        try (var out = new DataOutputStream(bytes)) {
            out.writeUTF("worldspeaker-exchange-v1");
            for (UUID id : List.of(t.transaction, t.player, t.selection)) out.writeUTF(id.toString());
            out.writeLong(t.revision); out.writeLong(t.expiresAt);
            for (String field : List.of(t.world,t.character,t.repository,t.contentsHash,t.catalogueHash,t.payment,t.reward,
                    e.stage.name(),Objects.toString(e.consentEvent,""),Objects.toString(e.paymentReceipt,""),Objects.toString(e.rewardReceipt,"")))
                out.writeUTF(field);
        }
        try {
            Path temp = Files.createTempFile(directory, ".write-", ".tmp", PosixFilePermissions.asFileAttribute(PosixFilePermissions.fromString("rw-------")));
            byte[] data = bytes.toByteArray();
            try (var channel = FileChannel.open(temp, WRITE, LinkOption.NOFOLLOW_LINKS)) {
                ByteBuffer buffer = ByteBuffer.allocate(data.length + 32).put(data).put(digest(data)).flip();
                while (buffer.hasRemaining()) channel.write(buffer);
                channel.force(true);
            }
            Files.move(temp, file(t.transaction), StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING);
            try (var dir = FileChannel.open(directory, READ)) { dir.force(true); }
            entries.put(t.transaction, e);
            return e;
        } catch (IOException | RuntimeException failure) { failed = true; throw failure; }
    }
    private static Entry read(Path path) throws IOException {
        if (!Files.isRegularFile(path,LinkOption.NOFOLLOW_LINKS) || Files.size(path)>131072) throw new IOException("Invalid journal file");
        byte[] all = Files.readAllBytes(path);
        if (all.length < 32) throw new IOException("Truncated journal");
        byte[] data = Arrays.copyOf(all,all.length-32);
        if (!MessageDigest.isEqual(digest(data),Arrays.copyOfRange(all,data.length,all.length))) throw new IOException("Journal checksum mismatch");
        try (var in = new DataInputStream(new ByteArrayInputStream(data))) {
            if (!in.readUTF().equals("worldspeaker-exchange-v1")) throw new IOException("Unknown journal version");
            Terms terms = new Terms(UUID.fromString(in.readUTF()),UUID.fromString(in.readUTF()),UUID.fromString(in.readUTF()),
                    in.readLong(),in.readLong(),in.readUTF(),in.readUTF(),in.readUTF(),in.readUTF(),in.readUTF(),in.readUTF(),in.readUTF());
            Stage stage = Stage.valueOf(in.readUTF());
            String event=in.readUTF(), payment=in.readUTF(), reward=in.readUTF();
            if (in.available()!=0) throw new IOException("Unexpected journal data");
            return new Entry(terms,stage,event.isEmpty()?null:UUID.fromString(event),payment.isEmpty()?null:payment,reward.isEmpty()?null:reward);
        }
    }
    public synchronized void close() throws IOException { lockChannel.close(); }
}
