import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import java.nio.file.Path;
import java.util.UUID;
import org.worldspeaker.compat.StartupConfig;
import org.worldspeaker.compat.InteractionPolicy;

/** Separate fresh-JVM startup reader. Never shipped in a production mod. */
public final class StartupPolicyProbe {
    public static void main(String[] args) throws Exception {
        var loaded = StartupConfig.load(Path.of(args[0]));
        var policy = loaded.serverConfig().interactionPolicy();
        var result = new JsonObject();
        result.addProperty("bundleDigest", loaded.configSetSha256());
        result.addProperty("allowsA", policy.allows(UUID.fromString("00000000-0000-4000-8000-000000000001"), InteractionPolicy.CONVERSE_PERMISSION));
        result.addProperty("allowsB", policy.allows(UUID.fromString("00000000-0000-4000-8000-000000000002"), InteractionPolicy.CONVERSE_PERMISSION));
        result.addProperty("allAuthenticated", policy.allAuthenticatedPlayers());
        result.addProperty("abilityRevision", loaded.abilityPolicy().revision());
        var denials = new JsonArray();
        for (var denial : loaded.abilityPolicy().denials()) denials.add(denial.abilityId());
        result.add("deniedAbilities", denials);
        result.addProperty("scope", "fresh_jvm_startup_snapshot_not_running_minecraft");
        System.out.println(result);
    }
}
