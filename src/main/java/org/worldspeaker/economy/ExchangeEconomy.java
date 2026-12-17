package org.worldspeaker.economy;

import com.google.gson.stream.JsonReader;
import com.google.gson.stream.JsonToken;
import java.io.IOException;
import java.math.BigInteger;
import java.util.List;
import java.util.Map;
import java.util.Set;

/** Server-thread authority over one immutable economic revision. Never performs I/O or world effects. */
final class ExchangeEconomy implements AutoCloseable {
    private static final Set<String> ADMIN = Set.of("minecraft:command_block", "minecraft:chain_command_block",
            "minecraft:repeating_command_block", "minecraft:command_block_minecart");
    enum Outcome { APPROVED, INSUFFICIENT, PROHIBITED, UNRESOLVED }
    record Amount(String id, int count) {
        Amount {
            if (id == null || id.length() > 256 || !id.matches("[a-z0-9_.-]+:[a-z0-9_./-]+") ||
                    count < 1 || count > 999999) throw new IllegalArgumentException("Invalid amount");
        }
    }
    record Value(BigInteger numerator, BigInteger denominator) implements Comparable<Value> {
        Value {
            if (numerator.signum() < 0 || denominator.signum() <= 0) throw new IllegalArgumentException("Invalid value");
            var divisor = numerator.gcd(denominator);
            numerator = numerator.divide(divisor);
            denominator = denominator.divide(divisor);
        }
        static Value parse(String text) {
            if (text == null || text.length() > 513 || !text.matches("[1-9][0-9]{0,255}(?:/[1-9][0-9]{0,255})?"))
                throw new IllegalArgumentException("Invalid price");
            String[] parts = text.split("/");
            return new Value(new BigInteger(parts[0]), parts.length == 1 ? BigInteger.ONE : new BigInteger(parts[1]));
        }
        Value add(Value other) {
            return new Value(numerator.multiply(other.denominator).add(other.numerator.multiply(denominator)),
                    denominator.multiply(other.denominator));
        }
        Value times(int count) { return new Value(numerator.multiply(BigInteger.valueOf(count)), denominator); }
        @Override public int compareTo(Value other) {
            return numerator.multiply(other.denominator).compareTo(other.numerator.multiply(denominator));
        }
    }
    record Price(Value value, boolean offering, boolean reward) {
        Price {
            if (value == null || value.numerator().signum() <= 0) throw new IllegalArgumentException("Invalid price");
        }
    }
    /** Immutable prices are data, not an execution capability. The worker computes their fingerprint. */
    static final class Snapshot {
        private final String context;
        private final Map<String, Price> values;
        private final String fingerprint;
        Snapshot(String context, Map<String, Price> values) {
            if (context == null || !context.matches("[a-f0-9]{64}") || values == null || values.size() > 10000)
                throw new IllegalArgumentException("Invalid manifest");
            this.context = context;
            this.values = Map.copyOf(values);
            for (String id : this.values.keySet()) new Amount(id, 1);
            this.fingerprint = ExchangeEconomy.fingerprint(this.values);
        }
        String context() { return context; }
        Map<String, Price> values() { return values; }
        private String fingerprint() { return fingerprint; }
        @Override public boolean equals(Object other) {
            return other instanceof Snapshot snapshot && context.equals(snapshot.context) && values.equals(snapshot.values);
        }
        @Override public int hashCode() { return java.util.Objects.hash(context, values); }
        @Override public String toString() { return "Snapshot[context="+context+", entries="+values.size()+"]"; }
        Outcome assess(List<Amount> offering, List<Amount> reward) {
            if (offering == null || reward == null || offering.isEmpty() || reward.isEmpty() ||
                    offering.size() > 54 || reward.size() > 54) return Outcome.UNRESOLVED;
            Value offered = new Value(BigInteger.ZERO, BigInteger.ONE);
            Value required = offered;
            boolean unresolved = false;
            for (int side = 0; side < 2; side++) for (Amount amount : side == 0 ? offering : reward) {
                if (ADMIN.contains(amount.id())) return Outcome.PROHIBITED;
                Price price = values.get(amount.id());
                if (price == null) { unresolved = true; continue; }
                if (side == 0 ? !price.offering() : !price.reward()) return Outcome.PROHIBITED;
                if (side == 0) offered = offered.add(price.value().times(amount.count()));
                else required = required.add(price.value().times(amount.count()));
            }
            if (unresolved || required.numerator().signum() == 0 || offered.numerator().signum() == 0)
                return Outcome.UNRESOLVED;
            return offered.compareTo(required) >= 0 ? Outcome.APPROVED : Outcome.INSUFFICIENT;
        }
    }

    /** Only this owner can issue a lease. Reusing catalogue objects can never recreate a revoked lease. */
    static final class Proof {
        private final Snapshot snapshot;
        private final long generation;
        private Proof(Snapshot snapshot, long generation) { this.snapshot=snapshot;this.generation=generation; }
        Snapshot snapshot() { return snapshot; }
        String context() { return snapshot.context(); }
        long generation() { return generation; }
    }
    enum State { STARTING, ACTIVE, UNAVAILABLE, STALE, FUTURE_REFRESH, OUT_OF_ORDER,
                 REVISION_CONFLICT, REVISION_LIMIT, GENERATION_LIMIT, CLOSED }
    record Status(State state, String context, long generation, long ageNanos, int knownRevisions) {}
    private record Revision(String fingerprint, boolean conflicted) {}
    // Finite implementation memory bound, not a negotiation, economic or agreement policy.
    static final int MAX_KNOWN_REVISIONS=1024;
    private final Thread owner = Thread.currentThread();
    private final long freshnessNanos;
    private final int maximumRevisions;
    private final Map<String,Revision> revisions=new java.util.HashMap<>();
    private Proof current;
    private long observed, lastResult, generation;
    private boolean hasResult, exhausted, closed;
    private State state=State.STARTING;
    ExchangeEconomy(long freshnessNanos) { this(freshnessNanos,MAX_KNOWN_REVISIONS); }
    ExchangeEconomy(long freshnessNanos,int maximumRevisions) {
        if (freshnessNanos < 1 || maximumRevisions < 1 || maximumRevisions > MAX_KNOWN_REVISIONS)
            throw new IllegalArgumentException("Invalid authority bounds");
        this.freshnessNanos = freshnessNanos;
        this.maximumRevisions=maximumRevisions;
    }
    private void owner() {
        if (Thread.currentThread() != owner) throw new IllegalStateException("Server thread required");
    }
    private void revoke(State reason) { current=null;state=reason; }
    void adopt(Snapshot next, long observedNanos, long now) {
        owner();
        // Expire before considering equality: an unobserved gap is still a gap.
        current(now);
        if (closed || exhausted) return;
        long age=now-observedNanos;
        if (age<0) { revoke(State.FUTURE_REFRESH);return; }
        if (age>=freshnessNanos) { revoke(State.STALE);return; }
        if (hasResult && observedNanos-lastResult<=0) { revoke(State.OUT_OF_ORDER);return; }
        hasResult=true;lastResult=observedNanos;
        if (next==null) { revoke(State.UNAVAILABLE);return; }
        var known=revisions.get(next.context());
        if (known==null) {
            if (revisions.size()>=maximumRevisions) { exhausted=true;revoke(State.REVISION_LIMIT);return; }
            revisions.put(next.context(),new Revision(next.fingerprint(),false));
        } else if (known.conflicted() || !known.fingerprint().equals(next.fingerprint())) {
            revisions.put(next.context(),new Revision(known.fingerprint(),true));
            revoke(State.REVISION_CONFLICT);return;
        }
        if (current==null || !current.context().equals(next.context()) ||
                !current.snapshot().fingerprint().equals(next.fingerprint())) {
            if (generation==Long.MAX_VALUE) { exhausted=true;revoke(State.GENERATION_LIMIT);return; }
            current=new Proof(next,++generation);
        }
        observed=observedNanos;state=State.ACTIVE;
    }
    Proof current(long now) {
        owner();
        if (current!=null) {
            long age=now-observed;
            if (age<0) revoke(State.FUTURE_REFRESH);
            else if (age>=freshnessNanos) revoke(State.STALE);
        }
        return current;
    }
    boolean authorizes(Proof proof, long now) {
        owner();
        return proof!=null && current(now)==proof;
    }
    Status status(long now) {
        owner();var proof=current(now);
        return new Status(state,proof==null?null:proof.context(),generation,proof==null?-1:now-observed,revisions.size());
    }
    @Override public void close() { owner();closed=true;revisions.clear();revoke(State.CLOSED); }

    private static String fingerprint(Map<String,Price> values) {
        try {
            var digest=java.security.MessageDigest.getInstance("SHA-256");
            fingerprintPart(digest,"worldspeaker-economic-values-v1");
            for (var row:new java.util.TreeMap<>(values).entrySet()) {
                fingerprintPart(digest,row.getKey());
                fingerprintPart(digest,row.getValue().value().numerator().toString());
                fingerprintPart(digest,row.getValue().value().denominator().toString());
                digest.update((byte)(row.getValue().offering()?1:0));
                digest.update((byte)(row.getValue().reward()?1:0));
            }
            return java.util.HexFormat.of().formatHex(digest.digest());
        } catch (java.security.NoSuchAlgorithmException impossible) { throw new AssertionError(impossible); }
    }
    private static void fingerprintPart(java.security.MessageDigest digest,String text) {
        byte[] bytes=text.getBytes(java.nio.charset.StandardCharsets.UTF_8);
        digest.update((byte)(bytes.length>>>24));digest.update((byte)(bytes.length>>>16));
        digest.update((byte)(bytes.length>>>8));digest.update((byte)bytes.length);digest.update(bytes);
    }

    static Snapshot decode(String json) throws IOException {
        if (json == null || json.length() > 2 * 1024 * 1024) throw new IOException("Manifest limit");
        try (var reader = new JsonReader(new java.io.StringReader(json))) {
            var fields = new java.util.HashSet<String>();
            Integer version = null;
            String context = null;
            var values = new java.util.HashMap<String, Price>();
            reader.beginObject();
            while (reader.hasNext()) {
                String field = reader.nextName();
                if (!fields.add(field)) throw new IOException("Duplicate field");
                switch (field) {
                    case "schemaVersion" -> {
                        if (reader.peek() != JsonToken.NUMBER) throw new IOException("Invalid version");
                        String token = reader.nextString();
                        if (!token.equals("1")) throw new IOException("Invalid version");
                        version = 1;
                    }
                    case "context" -> {
                        if (reader.peek() != JsonToken.STRING) throw new IOException("Invalid context");
                        context = reader.nextString();
                    }
                    case "values" -> {
                        reader.beginArray();
                        while (reader.hasNext()) {
                            if (values.size() >= 10000) throw new IOException("Manifest limit");
                            var row = new java.util.HashSet<String>();
                            String id = null;
                            Value value = null;
                            Boolean offering = null, reward = null;
                            reader.beginObject();
                            while (reader.hasNext()) {
                                String key = reader.nextName();
                                if (!row.add(key)) throw new IOException("Duplicate price field");
                                switch (key) {
                                    case "id" -> { if (reader.peek() != JsonToken.STRING) throw new IOException("Invalid item"); id = reader.nextString(); }
                                    case "value" -> { if (reader.peek() != JsonToken.STRING) throw new IOException("Invalid value"); value = Value.parse(reader.nextString()); }
                                    case "offering", "reward" -> {
                                        if (reader.peek() != JsonToken.BOOLEAN) throw new IOException("Invalid direction");
                                        boolean flag = reader.nextBoolean();
                                        if (key.equals("offering")) offering = flag; else reward = flag;
                                    }
                                    default -> throw new IOException("Unknown price field");
                                }
                            }
                            reader.endObject();
                            if (id == null || value == null || offering == null || reward == null || row.size() != 4)
                                throw new IOException("Incomplete price");
                            new Amount(id, 1);
                            if (values.putIfAbsent(id, new Price(value, offering, reward)) != null)
                                throw new IOException("Duplicate item");
                        }
                        reader.endArray();
                    }
                    default -> throw new IOException("Unknown manifest field");
                }
            }
            reader.endObject();
            if (!fields.equals(Set.of("schemaVersion", "context", "values")) || version == null ||
                    reader.peek() != JsonToken.END_DOCUMENT) throw new IOException("Incomplete manifest");
            return new Snapshot(context, values);
        } catch (RuntimeException invalid) { throw new IOException("Invalid economic manifest"); }
    }
}
