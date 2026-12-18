package org.worldspeaker.compat;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.attribute.PosixFilePermissions;
import java.util.concurrent.atomic.AtomicBoolean;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import static org.junit.jupiter.api.Assertions.*;

/** Actual descriptor/helper boundary; no Minecraft runtime or production files. */
class PrivateFileReaderAncestorLivenessTest {
    @TempDir Path temporary;
    private static final byte[] BYTES="private fixture bytes".getBytes(StandardCharsets.UTF_8);
    @FunctionalInterface interface Mutation { void run(Path ancestor) throws IOException; }
    private Path source() throws IOException {
        Path ancestor=Files.createTempDirectory(temporary.toRealPath(),"ancestor-");
        Files.setPosixFilePermissions(ancestor,PosixFilePermissions.fromString("rwx------"));
        Path parent=Files.createDirectory(ancestor.resolve("private"));
        Files.setPosixFilePermissions(parent,PosixFilePermissions.fromString("rwx------"));
        Path source=Files.write(parent.resolve("source.txt"),BYTES);
        Files.setPosixFilePermissions(source,PosixFilePermissions.fromString("rw-------"));
        return source;
    }
    private byte[] read(Path source,Mutation mutation) throws IOException {
        AtomicBoolean ran=new AtomicBoolean();
        try {
            return PrivateFileReader.readForTest(source,StartupConfig.MAX_BOOTSTRAP_BYTES,false,2000,()->{
                try {mutation.run(source.getParent().getParent());ran.set(true);}
                catch(IOException failure) {throw new AssertionError(failure);}
            },null);
        } finally {
            assertTrue(ran.get(),"mutation must happen after the actual source descriptor opens");
            assertEquals(0,PrivateFileReader.activeChildrenForTest(),"actual helper must be reaped");
        }
    }
    @Test void addingAnUnrelatedSiblingFileDoesNotReplaceTheTrustedPath() throws Exception {
        Path source=source();assertArrayEquals(BYTES,read(source,a->Files.writeString(a.resolve("sibling.txt"),"unrelated")));
    }
    @Test void addingAnUnrelatedSiblingDirectoryDoesNotReplaceTheTrustedPath() throws Exception {
        Path source=source();assertArrayEquals(BYTES,read(source,a->Files.createDirectory(a.resolve("sibling"))));
    }
    @Test void removingAnUnrelatedSiblingDirectoryDoesNotReplaceTheTrustedPath() throws Exception {
        Path source=source();Files.createDirectory(source.getParent().getParent().resolve("sibling"));
        assertArrayEquals(BYTES,read(source,a->Files.delete(a.resolve("sibling"))));
    }
    @Test void aChangedAncestorPermissionStillRejectsTheDescriptorEvenIfItRemainsNonwritable() throws Exception {
        Path source=source();Path ancestor=source.getParent().getParent();
        try {
            assertThrows(IOException.class,()->read(source,a->Files.setPosixFilePermissions(a,PosixFilePermissions.fromString("r-x------"))));
        } finally {Files.setPosixFilePermissions(ancestor,PosixFilePermissions.fromString("rwx------"));}
    }
    @Test void aReplacedAncestorSymlinkStillRejectsTheDescriptor() throws Exception {
        Path source=source();
        assertThrows(IOException.class,()->read(source,a->{
            Path moved=a.resolveSibling(a.getFileName()+"-moved");Files.move(a,moved);Files.createSymbolicLink(a,moved);
        }));
    }
}
