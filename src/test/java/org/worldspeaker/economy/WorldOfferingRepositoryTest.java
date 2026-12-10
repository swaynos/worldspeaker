package org.worldspeaker.economy;

import net.minecraft.world.item.ItemStack;
import net.minecraft.world.item.Items;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import java.nio.file.Files;
import java.nio.file.Path;
import static org.junit.jupiter.api.Assertions.*;

class WorldOfferingRepositoryTest {
    @ParameterizedTest @ValueSource(strings={"unloaded","reach","occlusion","lock","loot","protected","ender chest","inventory","shulker box","unsupported","blocked"})
    void rejectedBeforeAnySlotRead(String reason) {
        var f=new OfferingFixture();
        switch(reason) {
            case "unloaded" -> f.repo.loaded=false;
            case "reach" -> f.repo.reached=false;
            case "occlusion" -> f.repo.visible=false;
            default -> f.repo.flags(!reason.equals("protected"),reason.equals("lock"),reason.equals("loot"),reason.equals("blocked"),
                    java.util.List.of("ender chest","inventory","shulker box","unsupported").contains(reason)?reason:"chest");
        }
        assertThrows(IllegalArgumentException.class,()->WorldOfferingRepository.resolve(f.repo));
        assertEquals(0,f.repo.reads);
    }
    @Test void copiesAllWorldSlotsWithoutMutationAndDetectsHopperChanges() {
        var f=new OfferingFixture(); var before=f.repo.slots.get(f.repo.p).getFirst().copy();
        var snapshot=WorldOfferingRepository.resolve(f.repo);
        assertTrue(snapshot.matches(f.repo)); assertTrue(ItemStack.matches(before,f.repo.slots.get(f.repo.p).getFirst()));
        f.repo.slots.get(f.repo.p).set(5,new ItemStack(Items.DIRT)); assertFalse(snapshot.matches(f.repo));
    }
    @Test void replacedChestAtSameCoordinatesIsDifferent() {
        var f=new OfferingFixture();var snapshot=WorldOfferingRepository.resolve(f.repo);var p=f.repo.parts.get(f.repo.p);
        f.repo.parts.put(f.repo.p,new WorldOfferingRepository.Part(p.position(),new Object(),p.kind(),27,true,false,false,false,null));
        assertFalse(snapshot.matches(f.repo));
    }
    @Test void doubleChestBothHalvesAndTopologyAreBound() {
        var f=new OfferingFixture(); f.repo.pair(); f.repo.slots.get(f.repo.q).set(3,new ItemStack(Items.DIRT));
        var snapshot=WorldOfferingRepository.resolve(f.repo); assertEquals("double chest",snapshot.label());
        assertTrue(snapshot.request(OfferingFixture.PLAYER,1).contains("minecraft:dirt"));
        f.repo.parts.remove(f.repo.q); assertFalse(snapshot.matches(f.repo));
    }
    @Test void lockedOrUnresolvedLootPartnerIsRejectedBeforeReadingEitherHalf() {
        var f=new OfferingFixture();f.repo.pair();var p=f.repo.parts.get(f.repo.q);
        f.repo.parts.put(f.repo.q,new WorldOfferingRepository.Part(p.position(),p.identity(),p.kind(),27,true,true,true,false,f.repo.p));
        assertThrows(IllegalArgumentException.class,()->WorldOfferingRepository.resolve(f.repo));assertEquals(0,f.repo.reads);
    }
    @Test void workerLaneIsDataOnlyAndRetainsFinitePermitsUntilServerDrain() {
        try (var lane = new MinecraftOfferingAccess.Lane()) {
            for(int i=0;i<4;i++) assertNotNull(lane.submit(null,null,"{}",false));
            assertNull(lane.submit(null,null,"{}",false));
            var result=assertTimeoutPreemptively(java.time.Duration.ofSeconds(2),()->{
                MinecraftOfferingAccess.Lane.Completed next;
                while((next=lane.poll())==null) java.util.concurrent.locks.LockSupport.parkNanos(1_000_000);
                return next;
            });
            assertEquals("UNAVAILABLE",result.result().status());assertNotNull(lane.submit(null,null,"{}",false));
            for(var field:MinecraftOfferingAccess.Lane.class.getDeclaredFields())
                assertFalse(field.getType().getName().contains("Server") || field.getType()==java.util.function.Consumer.class);
        }
    }
    @Test void emptyRepositoryCannotBeApproved() {
        var f=new OfferingFixture();f.repo.slots.get(f.repo.p).set(0,ItemStack.EMPTY);
        assertThrows(IllegalArgumentException.class,()->WorldOfferingRepository.resolve(f.repo));
    }
    @Test void productionBoundaryHasNoInventoryOrMutationAccessAndChecksLootBeforeGetItem() throws Exception {
        String source=Files.readString(Path.of("src/main/java/org/worldspeaker/economy/MinecraftOfferingRepository.java"));
        for(String forbidden:java.util.List.of("getInventory(","getMainHandItem(","getOffhandItem(","getEnderChestInventory(",
                "containerMenu","getCarried(","removeItem(","setItem(","openMenu(","unpackLootTable(","canOpen("))
            assertFalse(source.contains(forbidden),forbidden);
        assertTrue(source.contains("player.pick("));assertTrue(source.contains("getLootTable() != null"));
        String command=Files.readString(Path.of("src/main/java/org/worldspeaker/economy/PlayerAssessmentCommand.java"));
        assertTrue(command.indexOf("if (side.equals(\"offering\"))")<command.indexOf("player.getMainHandItem()"));
        assertTrue(Files.readString(Path.of("src/main/java/org/worldspeaker/economy/RepositoryAccessPolicy.java")).contains("check == null || !check.test"));
    }
}
