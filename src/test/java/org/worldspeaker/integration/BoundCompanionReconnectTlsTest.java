package org.worldspeaker.integration;

import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.nio.file.attribute.PosixFilePermissions;
import java.util.*;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.Timeout;
import org.junit.jupiter.api.io.TempDir;
import static org.junit.jupiter.api.Assertions.*;

/** Generated fixture credentials only; actual JDK TLS, no game or live provider. */
class BoundCompanionReconnectTlsTest {
    @TempDir Path temporary;
    private record Material(Path store,Path matching,Path unrelated) {}
    private static void openssl(Path root,String input,String...args) throws Exception {
        var command=new ArrayList<String>();command.add("openssl");command.addAll(List.of(args));
        var child=new ProcessBuilder(command).directory(root.toFile()).redirectOutput(ProcessBuilder.Redirect.DISCARD).redirectError(ProcessBuilder.Redirect.DISCARD).start();
        try {
            try(var stream=child.getOutputStream()){if(input!=null)stream.write(input.getBytes(StandardCharsets.UTF_8));}
            assertTrue(child.waitFor(10,TimeUnit.SECONDS),"fixture certificate setup timed out");
            assertEquals(0,child.exitValue(),"fixture certificate setup failed");
        } finally {
            if(child.isAlive()){child.destroyForcibly();assertTrue(child.waitFor(2,TimeUnit.SECONDS),"fixture certificate child reaped");}
        }
    }
    private Material material() throws Exception {
        Path root=temporary.toRealPath();Files.setPosixFilePermissions(root,PosixFilePermissions.fromString("rwx------"));
        Files.writeString(root.resolve("conf"),"[req]\ndistinguished_name=dn\n[dn]\n[ca]\nbasicConstraints=critical,CA:TRUE\n[leaf]\nsubjectAltName=IP:127.0.0.1\nbasicConstraints=CA:FALSE\n");
        for(String ca:List.of("matching","unrelated"))openssl(root,null,"req","-new","-x509","-newkey","rsa:2048","-nodes","-days","1","-subj","/CN=Fixture"+ca,"-config","conf","-extensions","ca","-out",ca+".pem","-keyout",ca+".key");
        openssl(root,null,"req","-new","-newkey","rsa:2048","-nodes","-subj","/CN=FixtureServer","-out","server.csr","-keyout","server.key");
        openssl(root,null,"x509","-req","-in","server.csr","-CA","matching.pem","-CAkey","matching.key","-set_serial","1","-days","1","-extfile","conf","-extensions","leaf","-out","server.pem");
        openssl(root,"fixture\n","pkcs12","-export","-in","server.pem","-inkey","server.key","-certfile","matching.pem","-out","server.p12","-passout","stdin");
        for(String name:List.of("matching.key","unrelated.key","server.key","server.p12"))Files.setPosixFilePermissions(root.resolve(name),PosixFilePermissions.fromString("rw-------"));
        return new Material(root.resolve("server.p12"),root.resolve("matching.pem"),root.resolve("unrelated.pem"));
    }
    @Test @Timeout(value=30,unit=TimeUnit.SECONDS)
    void anUnrelatedCertificateAuthorityStopsBeforeHttpAndDoesNotRetry() throws Exception {
        var fixture=material();ReconnectTlsFixture.exercise(fixture.store(),fixture.unrelated(),false);
    }
    @Test @Timeout(value=30,unit=TimeUnit.SECONDS)
    void aTrustedEndpointCanStillDenyHttpAuthorityWithoutCredentialRetries() throws Exception {
        var fixture=material();ReconnectTlsFixture.exercise(fixture.store(),fixture.matching(),true);
    }
}
