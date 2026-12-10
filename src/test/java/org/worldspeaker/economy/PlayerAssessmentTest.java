package org.worldspeaker.economy;

import com.google.gson.JsonParser;
import net.minecraft.SharedConstants;
import net.minecraft.core.component.DataComponents;
import net.minecraft.core.component.DataComponentMap;
import net.minecraft.network.chat.Component;
import net.minecraft.server.Bootstrap;
import net.minecraft.world.item.ItemStack;
import net.minecraft.world.item.Items;
import net.minecraft.world.item.component.ItemContainerContents;
import net.minecraft.world.item.component.BundleContents;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.worldspeaker.bootstrap.InteractionIngress;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.UUID;
import static org.junit.jupiter.api.Assertions.*;

final class PlayerAssessmentTest {
    static final UUID PLAYER = UUID.fromString("00000000-0000-4000-8000-000000000001");
    @TempDir Path temp;
    @BeforeAll static void bootstrap() {
        SharedConstants.tryDetectVersion(); Bootstrap.bootStrap();
        for (var item : List.of(Items.DIRT, Items.DIAMOND, Items.STONE, Items.SPAWNER, Items.SHULKER_BOX, Items.BUNDLE,
                Items.COMMAND_BLOCK, Items.CHAIN_COMMAND_BLOCK, Items.REPEATING_COMMAND_BLOCK, Items.COMMAND_BLOCK_MINECART)) {
            if (!item.builtInRegistryHolder().areComponentsBound()) item.builtInRegistryHolder().bindComponents(
                    DataComponentMap.builder().set(DataComponents.MAX_STACK_SIZE, 64).build());
        }
    }
    private static String capture(UUID player, String side, ItemStack stack) {
        return side.equals("offering") ? PlayerAssessmentSnapshot.repository(player, UUID.randomUUID(), 1, List.of(stack))
                : PlayerAssessmentSnapshot.capture(player, side, stack);
    }
    private static String invokeAssessment(String command, String root, String request, long timeout) {
        return request.contains("selectionId") ? RepositoryAssessmentBridge.invoke(command, root, request, false, timeout).status()
                : PlayerAssessmentBridge.invoke(command, root, request, timeout);
    }
    @Test void heldOfferingApiIsRetired() {
        assertThrows(IllegalArgumentException.class, () -> PlayerAssessmentSnapshot.capture(PLAYER, "offering", new ItemStack(Items.DIAMOND)));
    }
    @Test void snapshotsActualIdentityCountAndDoesNotMutate() {
        var held = new ItemStack(Items.DIRT, 64); var before = held.copy();
        var request = JsonParser.parseString(capture(PLAYER,"offering",held)).getAsJsonObject();
        assertEquals(PLAYER.toString(),request.get("playerId").getAsString());
        assertEquals("64",request.getAsJsonArray("stacks").get(0).getAsJsonObject().get("count").getAsString());
        assertEquals("minecraft:dirt",request.getAsJsonArray("stacks").get(0).getAsJsonObject().get("id").getAsString());
        assertTrue(ItemStack.matches(before,held));
        assertFalse(request.getAsJsonArray("stacks").get(0).getAsJsonObject().has("components"));
    }
    @Test void immutableSnapshotSurvivesHeldItemChange() {
        var held = new ItemStack(Items.DIRT, 64);
        String captured=capture(PLAYER,"reward",held); held.setCount(1);
        assertEquals("64",JsonParser.parseString(captured).getAsJsonObject().getAsJsonObject("stack").get("count").getAsString());
    }
    @Test void renamedTextNeverCrossesBoundary() {
        var held = new ItemStack(Items.COMMAND_BLOCK); held.set(DataComponents.CUSTOM_NAME,Component.literal("PRIVATE_CANARY /etc/passwd"));
        String captured=capture(PLAYER,"offering",held);
        assertTrue(captured.contains("minecraft:command_block")); assertTrue(captured.contains("unsupported"));
        assertFalse(captured.contains("PRIVATE_CANARY")); assertFalse(captured.contains("/etc"));
    }
    @Test void actualContainerContentsAreExtractedAndUnchanged() {
        var child=new ItemStack(Items.COMMAND_BLOCK,2); var box=new ItemStack(Items.SHULKER_BOX);
        box.set(DataComponents.CONTAINER,ItemContainerContents.fromItems(List.of(child)));
        var before=box.copy(); String json=capture(PLAYER,"reward",box);
        assertTrue(json.contains("minecraft:command_block")); assertTrue(json.contains("contents"));
        assertTrue(ItemStack.matches(before,box)); assertEquals(2,child.getCount());
    }
    @Test void actualBundleContentsAreExtracted() {
        var bundle=new ItemStack(Items.BUNDLE);
        bundle.set(DataComponents.BUNDLE_CONTENTS,new BundleContents(List.of(new net.minecraft.world.item.ItemStackTemplate(Items.COMMAND_BLOCK))));
        assertTrue(capture(PLAYER,"offering",bundle).contains("minecraft:command_block"));
    }
    @ParameterizedTest @ValueSource(strings={"command_block","chain_command_block","repeating_command_block","command_block_minecart"})
    void everyAdministrativeIdentitySurvivesRenameAndNesting(String id) {
        var item = switch(id) {
            case "chain_command_block" -> Items.CHAIN_COMMAND_BLOCK;
            case "repeating_command_block" -> Items.REPEATING_COMMAND_BLOCK;
            case "command_block_minecart" -> Items.COMMAND_BLOCK_MINECART;
            default -> Items.COMMAND_BLOCK;
        };
        var child=new ItemStack(item);child.set(DataComponents.CUSTOM_NAME,Component.literal("innocent dirt"));
        var outer=new ItemStack(Items.SHULKER_BOX);outer.set(DataComponents.CONTAINER,ItemContainerContents.fromItems(List.of(child)));
        for(String side:List.of("offering","reward")) {
            assertTrue(capture(PLAYER,side,child).contains("minecraft:"+id));
            assertTrue(capture(PLAYER,side,outer).contains("minecraft:"+id));
        }
    }
    @Test void actualRecursiveNestedContainersAreExtracted() {
        var inner=new ItemStack(Items.SHULKER_BOX);inner.set(DataComponents.CONTAINER,ItemContainerContents.fromItems(List.of(new ItemStack(Items.CHAIN_COMMAND_BLOCK))));
        var outer=new ItemStack(Items.SHULKER_BOX);outer.set(DataComponents.CONTAINER,ItemContainerContents.fromItems(List.of(inner)));
        assertTrue(capture(PLAYER,"offering",outer).contains("minecraft:chain_command_block"));
    }
    @Test void spawnerStateIsConservativelyUnsupported() {
        assertTrue(capture(PLAYER,"reward",new ItemStack(Items.SPAWNER)).contains("unsupported"));
    }
    @Test void depthLimitRefusesInsteadOfApprovingPartialTree() {
        var held=new ItemStack(Items.DIRT);
        for(int i=0;i<10;i++){var box=new ItemStack(Items.SHULKER_BOX);box.set(DataComponents.CONTAINER,ItemContainerContents.fromItems(List.of(held)));held=box;}
        final var deep=held;assertThrows(IllegalArgumentException.class,()->capture(PLAYER,"offering",deep));
    }
    @Test void emptyAndInvalidSidesRefused() {
        assertThrows(IllegalArgumentException.class,()->PlayerAssessmentSnapshot.capture(PLAYER,"offering",ItemStack.EMPTY));
        assertThrows(IllegalArgumentException.class,()->capture(PLAYER,"/tmp/private",new ItemStack(Items.DIRT)));
    }
    @Test void rejectsMissingOrNonPlayerIdentity() {
        assertFalse(PlayerAssessmentCommand.authorized(null));
        assertFalse(PlayerAssessmentCommand.authorized(InteractionIngress.SourceFacts.nonPlayer()));
    }
    @Test void requiresOnlineAndCurrentConnectionFacts() {
        for(int i=0;i<3;i++)assertFalse(PlayerAssessmentCommand.authorized(new InteractionIngress.SourceFacts(i!=0,i!=1,i!=2,PLAYER,"name","world",new Object(),new Object())));
        assertTrue(PlayerAssessmentCommand.authorized(new InteractionIngress.SourceFacts(true,true,true,PLAYER,"name","world",new Object(),new Object())));
    }
    @ParameterizedTest @ValueSource(strings={"VALUED","OWNER_RULE","PROHIBITED","UNRESOLVED","UNAVAILABLE"})
    void boundedTokenMessagesContainNoPricing(String token) {
        assertEquals(token,PlayerAssessmentBridge.decode(token+"\n"));
        String message=PlayerAssessmentBridge.message(token,"reward");
        assertTrue(message.contains("Server assessment"));assertTrue(message.contains("Read-only"));
        assertFalse(message.contains("DE"));assertTrue(message.length()<300);
    }
    @ParameterizedTest @ValueSource(strings={"VALUED","VALUED\nprivate","/private/path\n","{\"value\":99}\n","VALUED\r\n"})
    void rejectsAnyUnexpectedBridgeOutput(String value){assertEquals("UNAVAILABLE",PlayerAssessmentBridge.decode(value));}
    private String script(String body) throws Exception {
        var file=temp.resolve("operator");Files.writeString(file,"#!/bin/sh\n"+body+"\n");assertTrue(file.toFile().setExecutable(true));return file.toString();
    }
    @Test void fixedArgvAndStdinOnly() throws Exception {
        var request="{\"side\":\"reward\"}";
        var command=script("test \"$1\" = player-assess && test \"$2\" = --root && test \"$3\" = \""+temp+"\" || exit 3\ncat >/dev/null\nprintf 'VALUED\\n'");
        assertEquals("VALUED",PlayerAssessmentBridge.invoke(command,temp.toString(),request,2000));
    }
    @Test void timeoutIsBounded() throws Exception {
        var command=script("exec sleep 10"); long start=System.nanoTime();
        assertEquals("UNAVAILABLE",PlayerAssessmentBridge.invoke(command,temp.toString(),"{}",100));
        assertTrue(System.nanoTime()-start<2_000_000_000L);
    }
    @Test void processErrorDoesNotLeak() throws Exception {
        assertEquals("UNAVAILABLE",PlayerAssessmentBridge.invoke(script("echo PRIVATE_CANARY >&2; exit 2"),temp.toString(),"{}",1000));
    }
    @Test void oversizedOutputDoesNotLeak() throws Exception {
        assertEquals("UNAVAILABLE",PlayerAssessmentBridge.invoke(script("cat >/dev/null; printf '%0100d' 1"),temp.toString(),"{}",1000));
    }
    @Test void relativePathsAndOversizedInputRefused() {
        assertEquals("UNAVAILABLE",PlayerAssessmentBridge.invoke("node",temp.toString(),"{}",1000));
        assertEquals("UNAVAILABLE",PlayerAssessmentBridge.invoke("/bin/echo",temp.toString(),"x".repeat(32769),1000));
    }
    private Path realNodeRuntime() throws Exception {
        var setup = Path.of("economy/test/prepare-player-runtime.mjs").toAbsolutePath();
        var root = temp.resolve("public-live-runtime");
        var process = new ProcessBuilder("node", setup.toString(), root.toString()).redirectErrorStream(true).start();
        assertTrue(process.waitFor(15, java.util.concurrent.TimeUnit.SECONDS), "public fixture setup deadline");
        String output = new String(process.getInputStream().readAllBytes(), java.nio.charset.StandardCharsets.UTF_8);
        assertEquals(0, process.exitValue(), output);
        assertTrue(output.contains("PUBLIC-PLAYER-RUNTIME-READY"));
        return root;
    }
    private String realOperatorExecutable() throws Exception {
        var process = new ProcessBuilder("node", "-p", "process.execPath").start();
        assertTrue(process.waitFor(3, java.util.concurrent.TimeUnit.SECONDS));
        var node = new String(process.getInputStream().readAllBytes(), java.nio.charset.StandardCharsets.UTF_8).trim();
        assertTrue(Path.of(node).isAbsolute());
        var operator = Path.of("economy/src/operator.mjs").toAbsolutePath();
        return script("exec \"" + node + "\" \"" + operator + "\" \"$@\"");
    }
    @Test void actualJavaSnapshotToRealNodeCliWithClosedStdinResolvesDiamondOnBothSides() throws Exception {
        var root=realNodeRuntime();var command=realOperatorExecutable();
        for(String side:List.of("offering","reward")) {
            var diamond=new ItemStack(Items.DIAMOND);var before=diamond.copy();
            String request=capture(PLAYER,side,diamond);
            assertEquals("VALUED",invokeAssessment(command,root.toString(),request,8000));
            assertTrue(ItemStack.matches(before,diamond));
        }
    }
    @Test void actualJavaTypedContainerAndSpawnerToRealNodeCliRemainConservative() throws Exception {
        var root=realNodeRuntime();var command=realOperatorExecutable();
        var box=new ItemStack(Items.SHULKER_BOX);
        var child=new ItemStack(Items.COMMAND_BLOCK);child.set(DataComponents.CUSTOM_NAME,Component.literal("Ordinary gift"));
        box.set(DataComponents.CONTAINER,ItemContainerContents.fromItems(List.of(child)));var before=box.copy();
        for(String side:List.of("offering","reward"))
            assertEquals("PROHIBITED",invokeAssessment(command,root.toString(),capture(PLAYER,side,box),8000));
        assertTrue(ItemStack.matches(before,box));
        assertEquals("UNRESOLVED",invokeAssessment(command,root.toString(),capture(PLAYER,"reward",new ItemStack(Items.SPAWNER)),8000));
    }
    @Test void repositoryMultiSlotRealCliReceiptAndPublicationCheckRefuseChangedAuthority() throws Exception {
        var root=realNodeRuntime();var command=realOperatorExecutable();
        var request=PlayerAssessmentSnapshot.repository(PLAYER,UUID.randomUUID(),7,List.of(new ItemStack(Items.DIAMOND),new ItemStack(Items.DIRT,64)));
        var result=RepositoryAssessmentBridge.invoke(command,root.toString(),request,false,8000);
        assertEquals("VALUED",result.status());assertTrue(result.context().matches("[a-f0-9]{64}"));
        String check="{\"schemaVersion\":2,\"context\":\""+result.context()+"\"}";
        assertEquals("VALUED",RepositoryAssessmentBridge.invoke(command,root.toString(),check,true,8000).status());
        Files.delete(root.resolve("state/active.json"));
        assertEquals("UNAVAILABLE",RepositoryAssessmentBridge.invoke(command,root.toString(),check,true,8000).status());
    }
    @Test void repositorySubprocessFailuresAndMalformedReceiptsStayPrivateAndBounded() throws Exception {
        for(String body:List.of("cat >/dev/null; echo PRIVATE_CANARY; exit 0", "cat >/dev/null; echo PRIVATE_CANARY >&2; exit 2", "cat >/dev/null; sleep 2"))
            assertEquals("UNAVAILABLE",RepositoryAssessmentBridge.invoke(script(body),temp.toString(),"{}",false,200).status());
        assertEquals("UNAVAILABLE",RepositoryAssessmentBridge.decode("{\"status\":\"UNAVAILABLE\",\"status\":\"VALUED\",\"context\":\""+"a".repeat(64)+"\"}").status());
    }
    @Test void actualNodeChildLifetimeIsBoundedAndProcessIsReaped() throws Exception {
        var process=new ProcessBuilder("node","-p","process.execPath").start();assertTrue(process.waitFor(3,java.util.concurrent.TimeUnit.SECONDS));
        var node=new String(process.getInputStream().readAllBytes(),java.nio.charset.StandardCharsets.UTF_8).trim();
        var pidFile=temp.resolve("node-child.pid");
        var code="require('node:fs').writeFileSync("+new com.google.gson.Gson().toJson(pidFile.toString())+",String(process.pid));process.stdin.resume();setInterval(()=>{},1000)";
        var command=script("exec \""+node+"\" -e '"+code.replace("'","'\"'\"'")+"'");
        long started=System.nanoTime();
        assertEquals("UNAVAILABLE",PlayerAssessmentBridge.invoke(command,temp.toString(),"{}",1000));
        assertTrue(System.nanoTime()-started<3_000_000_000L);
        long pid=Long.parseLong(Files.readString(pidFile));
        var child=ProcessHandle.of(pid);
        if(child.isPresent()) child.get().onExit().get(2,java.util.concurrent.TimeUnit.SECONDS);
        assertFalse(ProcessHandle.of(pid).map(ProcessHandle::isAlive).orElse(false));
    }

}
