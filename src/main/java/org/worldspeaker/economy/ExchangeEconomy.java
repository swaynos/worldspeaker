package org.worldspeaker.economy;

import com.google.gson.stream.JsonReader;
import com.google.gson.stream.JsonToken;
import java.io.IOException;
import java.math.BigInteger;
import java.util.List;
import java.util.Map;
import java.util.Set;

/** Server-thread authority over one immutable economic revision. Never performs I/O or world effects. */
final class ExchangeEconomy {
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
    record Snapshot(String context, Map<String, Price> values) {
        Snapshot {
            if (context == null || !context.matches("[a-f0-9]{64}") || values.size() > 10000)
                throw new IllegalArgumentException("Invalid manifest");
            values = Map.copyOf(values);
        }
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

    private final Thread owner = Thread.currentThread();
    private final long freshnessNanos;
    private Snapshot current;
    private long observed;
    private String poisonedContext;
    ExchangeEconomy(long freshnessNanos) {
        if (freshnessNanos < 1) throw new IllegalArgumentException("Invalid freshness");
        this.freshnessNanos = freshnessNanos;
    }
    private void owner() {
        if (Thread.currentThread() != owner) throw new IllegalStateException("Server thread required");
    }
    void adopt(Snapshot next, long observedNanos, long now) {
        owner();
        if (next == null || now - observedNanos < 0 || now - observedNanos >= freshnessNanos ||
                next.context().equals(poisonedContext)) {
            current = null;
            return;
        }
        if (current != null && current.context().equals(next.context()) && !current.equals(next)) {
            poisonedContext = next.context();
            current = null;
            return;
        }
        // Keep the same proof identity for a healthy refresh of an unchanged revision.
        if (!next.equals(current)) current = next;
        observed = observedNanos;
    }
    Snapshot current(long now) {
        owner();
        if (current != null && (now - observed < 0 || now - observed >= freshnessNanos)) current = null;
        return current;
    }
    boolean authorizes(Snapshot proof, long now) {
        owner();
        return proof != null && current(now) == proof;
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
