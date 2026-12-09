package org.worldspeaker.economy;

import com.google.gson.Gson;
import com.google.gson.GsonBuilder;

import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.channels.FileChannel;
import java.nio.charset.StandardCharsets;
import java.nio.file.AtomicMoveNotSupportedException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.nio.file.StandardOpenOption;
import java.nio.file.attribute.FileAttribute;
import java.nio.file.attribute.PosixFilePermission;
import java.nio.file.attribute.PosixFilePermissions;
import java.util.Set;

final class EconomySnapshotWriter {
    private static final Gson GSON = new GsonBuilder().disableHtmlEscaping().create();
    private static final Set<PosixFilePermission> OWNER_FILE =
            PosixFilePermissions.fromString("rw-------");
    private static final Set<PosixFilePermission> OWNER_DIRECTORY =
            PosixFilePermissions.fromString("rwx------");

    private EconomySnapshotWriter() {}

    static Path write(Path configuredRoot, EconomySnapshot snapshot) throws IOException {
        Path root = configuredRoot.toAbsolutePath().normalize();
        if (root.getParent() == null) throw new IOException("economy root must not be a filesystem root");
        if (Files.isSymbolicLink(root)) throw new IOException("economy root must not be a symbolic link");
        FileAttribute<Set<PosixFilePermission>> privateDirectory =
                PosixFilePermissions.asFileAttribute(OWNER_DIRECTORY);
        Files.createDirectories(root, privateDirectory);
        if (Files.isSymbolicLink(root)) throw new IOException("economy root must not be a symbolic link");
        if (!Files.isDirectory(root, java.nio.file.LinkOption.NOFOLLOW_LINKS)) {
            throw new IOException("economy root is not a directory");
        }
        Files.setPosixFilePermissions(root, OWNER_DIRECTORY);

        Path target = root.resolve("snapshot.json");
        Path temporary = Files.createTempFile(root, ".snapshot-", ".tmp",
                PosixFilePermissions.asFileAttribute(OWNER_FILE));
        try {
            byte[] content = (GSON.toJson(snapshot.toJson()) + "\n").getBytes(StandardCharsets.UTF_8);
            try (FileChannel channel = FileChannel.open(temporary, StandardOpenOption.WRITE,
                    StandardOpenOption.TRUNCATE_EXISTING)) {
                ByteBuffer buffer = ByteBuffer.wrap(content);
                while (buffer.hasRemaining()) channel.write(buffer);
                channel.force(true);
            }
            Files.setPosixFilePermissions(temporary, OWNER_FILE);
            try {
                Files.move(temporary, target, StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING);
            } catch (AtomicMoveNotSupportedException unsupported) {
                throw new IOException("atomic snapshot replacement is not supported", unsupported);
            }
            Files.setPosixFilePermissions(target, OWNER_FILE);
            return target;
        } finally {
            Files.deleteIfExists(temporary);
        }
    }
}
