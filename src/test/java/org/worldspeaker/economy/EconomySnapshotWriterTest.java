package org.worldspeaker.economy;

import com.google.gson.JsonParser;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.attribute.PosixFilePermission;
import java.util.List;
import java.util.Set;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertArrayEquals;

final class EconomySnapshotWriterTest {
    @TempDir
    Path temporaryDirectory;

    @Test
    void writesDeterministicOwnerOnlySnapshotWithExactCountsAndCoverage() throws Exception {
        Path root = temporaryDirectory.resolve("private-economy");
        EconomySnapshot snapshot = new EconomySnapshot(
                List.of(
                        new EconomySnapshot.Item("minecraft:oak_log", List.of("minecraft:logs", "minecraft:logs_that_burn")),
                        new EconomySnapshot.Item("minecraft:birch_log", List.of("minecraft:logs")),
                        new EconomySnapshot.Item("example:machine", List.of(), "unknown")),
                List.of(new EconomySnapshot.Recipe("minecraft:birch_planks",
                        List.of(new EconomySnapshot.StackCount("minecraft:birch_log", 1)),
                        List.of(new EconomySnapshot.StackCount("minecraft:birch_planks", 4)),
                        List.of(new EconomySnapshot.StackCount("minecraft:bucket", 1),
                                new EconomySnapshot.StackCount("minecraft:bucket", 1)))),
                List.of(new EconomySnapshot.Coverage("example:custom", "example:unhandled", "unsupported_recipe_implementation")));

        Path output = EconomySnapshotWriter.write(root, snapshot);
        byte[] firstWrite = Files.readAllBytes(output);
        EconomySnapshotWriter.write(root, snapshot);

        assertEquals(root.resolve("snapshot.json"), output);
        assertArrayEquals(firstWrite, Files.readAllBytes(output));
        assertEquals(Set.of(PosixFilePermission.OWNER_READ, PosixFilePermission.OWNER_WRITE),
                Files.getPosixFilePermissions(output));
        assertEquals(Set.of(PosixFilePermission.OWNER_READ, PosixFilePermission.OWNER_WRITE,
                        PosixFilePermission.OWNER_EXECUTE),
                Files.getPosixFilePermissions(root));

        var json = JsonParser.parseString(Files.readString(output)).getAsJsonObject();
        assertEquals(1, json.get("schemaVersion").getAsInt());
        assertEquals(List.of("example:machine", "minecraft:birch_log", "minecraft:oak_log"),
                json.getAsJsonArray("items").asList().stream()
                        .map(value -> value.getAsJsonObject().get("id").getAsString()).toList());
        assertEquals("unknown", json.getAsJsonArray("items").get(0).getAsJsonObject()
                .get("acquisition").getAsString());
        var recipe = json.getAsJsonArray("recipes").get(0).getAsJsonObject();
        assertEquals("1", recipe.getAsJsonArray("inputs").get(0).getAsJsonObject().get("count").getAsString());
        assertEquals("4", recipe.getAsJsonArray("outputs").get(0).getAsJsonObject().get("count").getAsString());
        assertEquals("2", recipe.getAsJsonArray("returned").get(0).getAsJsonObject().get("count").getAsString());
        assertEquals("example:unhandled", json.getAsJsonArray("coverage").get(0).getAsJsonObject()
                .get("type").getAsString());
        assertFalse(json.has("capturedAt"));
        try (var files = Files.list(root)) {
            assertEquals(List.of("snapshot.json"), files.map(path -> path.getFileName().toString()).toList());
        }
    }

    @Test
    void reorderingUnorderedSnapshotCollectionsDoesNotChangeJsonBytes() {
        EconomySnapshot first = new EconomySnapshot(
                List.of(
                        new EconomySnapshot.Item("minecraft:oak_log", List.of("minecraft:logs_that_burn", "minecraft:logs")),
                        new EconomySnapshot.Item("minecraft:birch_log", List.of("minecraft:logs"))),
                List.of(
                        new EconomySnapshot.Recipe("minecraft:oak_planks",
                                List.of(new EconomySnapshot.StackCount("minecraft:oak_log", 1)),
                                List.of(new EconomySnapshot.StackCount("minecraft:oak_planks", 4)), List.of()),
                        new EconomySnapshot.Recipe("minecraft:birch_planks",
                                List.of(new EconomySnapshot.StackCount("minecraft:birch_log", 1)),
                                List.of(new EconomySnapshot.StackCount("minecraft:birch_planks", 4)), List.of())),
                List.of(new EconomySnapshot.Coverage("example:unsupported", "example:type", "unsupported_recipe_implementation")));
        EconomySnapshot reordered = new EconomySnapshot(
                List.of(
                        new EconomySnapshot.Item("minecraft:birch_log", List.of("minecraft:logs")),
                        new EconomySnapshot.Item("minecraft:oak_log", List.of("minecraft:logs", "minecraft:logs_that_burn"))),
                List.of(
                        new EconomySnapshot.Recipe("minecraft:birch_planks",
                                List.of(new EconomySnapshot.StackCount("minecraft:birch_log", 1)),
                                List.of(new EconomySnapshot.StackCount("minecraft:birch_planks", 4)), List.of()),
                        new EconomySnapshot.Recipe("minecraft:oak_planks",
                                List.of(new EconomySnapshot.StackCount("minecraft:oak_log", 1)),
                                List.of(new EconomySnapshot.StackCount("minecraft:oak_planks", 4)), List.of())),
                List.of(new EconomySnapshot.Coverage("example:unsupported", "example:type", "unsupported_recipe_implementation")));

        assertEquals(first.toJson().toString(), reordered.toJson().toString());
    }

    @Test
    void restrictsAnExistingRootDirectoryBeforeWriting() throws Exception {
        Path root = temporaryDirectory.resolve("existing-economy");
        Files.createDirectories(root);
        Files.setPosixFilePermissions(root, Set.of(PosixFilePermission.OWNER_READ,
                PosixFilePermission.OWNER_WRITE, PosixFilePermission.OWNER_EXECUTE,
                PosixFilePermission.GROUP_READ, PosixFilePermission.GROUP_EXECUTE));

        EconomySnapshotWriter.write(root, new EconomySnapshot(List.of(), List.of(), List.of()));

        assertEquals(Set.of(PosixFilePermission.OWNER_READ, PosixFilePermission.OWNER_WRITE,
                        PosixFilePermission.OWNER_EXECUTE),
                Files.getPosixFilePermissions(root));
    }

    @Test
    void refusesASymlinkedRoot() throws Exception {
        Path realRoot = temporaryDirectory.resolve("real-root");
        Files.createDirectories(realRoot);
        Path link = temporaryDirectory.resolve("root-link");
        Files.createSymbolicLink(link, realRoot);
        EconomySnapshot snapshot = new EconomySnapshot(List.of(), List.of(), List.of());

        assertThrows(java.io.IOException.class, () -> EconomySnapshotWriter.write(link, snapshot));
        assertFalse(Files.exists(realRoot.resolve("snapshot.json")));
    }
}
