package org.worldspeaker.economy;

import com.google.gson.JsonParser;
import net.fabricmc.loader.api.ModContainer;
import net.fabricmc.loader.api.Version;
import net.fabricmc.loader.api.metadata.ModMetadata;
import net.fabricmc.loader.api.metadata.ModOrigin;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import java.lang.reflect.Proxy;
import java.nio.file.*;
import java.util.*;
import java.util.zip.*;
import static org.junit.jupiter.api.Assertions.*;

class VoiceCompatibilityTest {
    @TempDir Path tmp;
    private static <T> T stub(Class<T> type, Map<String, Object> values) {
        return type.cast(Proxy.newProxyInstance(type.getClassLoader(), new Class<?>[]{type},
                (self, method, args) -> switch (method.getName()) {
                    case "hashCode" -> System.identityHashCode(self);
                    case "equals" -> self == args[0];
                    default -> values.get(method.getName());
                }));
    }
    private static ModContainer mod(String id, String version, Path file, ModContainer parent, String entry) throws Exception {
        var metadata = stub(ModMetadata.class, Map.of("getId", id, "getVersion", Version.parse(version)));
        var origin = stub(ModOrigin.class, Map.of("getKind", parent == null ? ModOrigin.Kind.PATH : ModOrigin.Kind.NESTED,
                "getPaths", List.of(file), "getParentModId", "voicechat", "getParentSubLocation", entry));
        return stub(ModContainer.class, Map.of("getMetadata", metadata, "getOrigin", origin, "getContainingMod", Optional.ofNullable(parent)));
    }
    @Test void counterfeitAndUnknownFailClosed() throws Exception {
        var file = Files.writeString(tmp.resolve("fake.jar"), "not the reviewed build");
        var fake = mod("voicechat", "2.6.27+26.3", file, null, "");
        var mods = List.of(fake);
        assertFalse(RepositoryAccessPolicy.allowsMods(mods, RepositoryAccessPolicy.review(mods), null, null));
    }
    @Test void reviewedDistributionAndRealAssessment() throws Exception {
        String path = System.getenv("WORLDSPEAKER_TEST_VOICE_JAR");
        org.junit.jupiter.api.Assumptions.assumeTrue(path != null, "Requires reviewed distribution");
        var file = Path.of(path);
        var mods = new ArrayList<ModContainer>();
        try (var zip = new ZipFile(file.toFile())) {
            var root = JsonParser.parseString(new String(zip.getInputStream(zip.getEntry("fabric.mod.json")).readAllBytes())).getAsJsonObject();
            var voice = mod(root.get("id").getAsString(),root.get("version").getAsString(),file,null,"");
            mods.add(voice);
            for (var child : root.getAsJsonArray("jars")) {
                var entry = child.getAsJsonObject().get("file").getAsString();
                try (var nested = new ZipInputStream(zip.getInputStream(zip.getEntry(entry)))) {
                    for (ZipEntry e; (e = nested.getNextEntry()) != null;) if (e.getName().equals("fabric.mod.json")) {
                        var meta = JsonParser.parseString(new String(nested.readAllBytes())).getAsJsonObject();
                        mods.add(mod(meta.get("id").getAsString(),meta.get("version").getAsString(),file,voice,entry));
                    }
                }
            }
        }
        var verified = RepositoryAccessPolicy.review(mods);
        assertEquals(10, verified.size());
        for (String kind : List.of("chest", "barrel")) {
            var f = new OfferingFixture();
            f.useRealOperator(tmp.resolve(kind));
            f.repo.flags(RepositoryAccessPolicy.allowsMods(mods,verified,null,null),false,false,false,kind);
            f.addressed("Athena, I have an offering");
            f.follow("the " + kind + " I'm looking at");
            assertNull(f.request);
            f.follow("yes");
            assertNotNull(f.request);
            f.controller.tick(); f.controller.tick();
            assertTrue(f.messages.getLast().contains("only an assessment"), f.messages.toString());
            assertEquals(1,f.repo.slots.get(f.repo.p).getFirst().getCount());
        }
        for(var other : List.of(mod("claims", "1", file,null,""),mod("claims", "1",file,mods.getFirst(),"META-INF/jars/voicechat-api-2.6.27.jar"),mod("voicechat_api","2.6.27",file,null,""))) {
            var extra = new ArrayList<>(mods);extra.add(other);
            var f = new OfferingFixture();
            f.repo.flags(RepositoryAccessPolicy.allowsMods(extra,RepositoryAccessPolicy.review(extra),null,null),false,false,false,"barrel");
            assertThrows(IllegalArgumentException.class,()->WorldOfferingRepository.resolve(f.repo));
            assertEquals(0,f.repo.reads);
        }
    }
}
