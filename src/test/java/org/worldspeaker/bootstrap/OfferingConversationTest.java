package org.worldspeaker.bootstrap;

import org.worldspeaker.economy.OfferingFixture;
import net.minecraft.world.item.ItemStack;
import net.minecraft.world.item.Items;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import java.util.List;
import java.util.UUID;
import static org.junit.jupiter.api.Assertions.*;

class OfferingConversationTest {
    @Test void realServerAuthoredConversationRequiresRepositoryAndExplicitConsent() {
        var f=new OfferingFixture();f.addressed("Athena, I have an offering");
        assertTrue(f.messages.getLast().startsWith("Where is your offering?"));assertEquals(0,f.repo.reads);
        f.follow("the chest I'm looking at");assertTrue(f.messages.getLast().contains("all its contents"));assertNull(f.request);
        f.follow("yes");assertNotNull(f.request);assertTrue(f.request.contains("selectionId"));
        f.controller.tick();f.controller.tick();assertTrue(f.messages.getLast().contains("only an assessment"));
        assertEquals(1,f.repo.slots.get(f.repo.p).getFirst().getCount());
        assertNull(f.controller.contextual(f.context,"yes",f.now));
    }
    @Test void configurableNameAliasAndExplicitTradeIntentWorkWithoutZeus() {
        var f=new OfferingFixture();f.addressed("Owl, I'd like to trade");assertTrue(f.messages.getLast().startsWith("Where"));
        assertEquals(OfferingConversation.Turn.UNRELATED,OfferingConversation.parse("I read an offering story", "Athena",List.of(),false));
        assertEquals(OfferingConversation.Turn.UNRELATED,OfferingConversation.parse("Zeus, I have an offering", "Athena",List.of(),true));
    }
    @Test void noPendingSessionCannotCaptureAChestOrYesFromAmbientChat() {
        var f=new OfferingFixture();assertNull(f.controller.contextual(f.context,"the chest I'm looking at",f.now));
        assertNull(f.controller.contextual(f.context,"yes",f.now));assertEquals(0,f.repo.reads);
    }
    @Test void unrelatedChatClosesOfferingButIsNotCaptured() {
        var f=new OfferingFixture();f.selected();assertNull(f.controller.contextual(f.context,"Steve, meet me outside",f.now));
        assertNull(f.controller.contextual(f.context,"yes",f.now));assertNull(f.request);
    }
    @Test void unrelatedAddressedQuestionIsNotConsumedByOfferingController() {
        var f=new OfferingFixture();f.selected();assertFalse(f.controller.handles(f.context,"Athena, what is rain",true,"Athena",List.of()));
        assertNull(f.controller.contextual(f.context,"yes",f.now));
    }
    @Test void anotherPlayerCannotSeeOrConfirmThePendingOffering() {
        var f=new OfferingFixture();f.selected();var source=new InteractionIngress.SourceFacts(true,true,true,UUID.randomUUID(),"Other","minecraft:overworld",new Object(),new Object());
        var other=new OfferingConversation.Context(source,new Object(),f.context.owner(),f.context.configuration(),1,1,1,"deity");
        assertNull(f.controller.contextual(other,"yes",f.now));assertNull(f.request);
        f.follow("yes");assertNotNull(f.request);
    }
    @Test void failedQuestionDeliveryNeverOpensAWindow() {
        var f=new OfferingFixture();f.publish=false;f.addressed("Athena, I have an offering");f.publish=true;
        assertNull(f.controller.contextual(f.context,"the chest I'm looking at",f.now));
    }
    @Test void fixedWindowExpiresAtThirtySecondsAndDoesNotAcceptOldCaptures() {
        var f=new OfferingFixture();f.selected();f.now+=OfferingConversation.WINDOW_NANOS;
        assertNull(f.controller.contextual(f.context,"yes",f.now));assertNull(f.request);
    }
    @ParameterizedTest @ValueSource(strings={"connection","world","generation","gate","configuration","character","connectionGeneration","disconnect"})
    void changedContextInvalidates(String change) {
        var f=new OfferingFixture();f.selected();var c=f.context;var source=c.source();
        if(change.equals("connection")) source=new InteractionIngress.SourceFacts(true,true,true,source.playerId(),source.playerName(),source.worldId(),source.player(),new Object());
        f.context=change.equals("disconnect")?null:new OfferingConversation.Context(source,change.equals("world")?new Object():c.world(),c.owner(),
                change.equals("configuration")?new Object():c.configuration(),change.equals("generation")?2:1,change.equals("gate")?2:1,
                change.equals("connectionGeneration")?2:1,change.equals("character")?"other":c.characterId());
        assertNull(f.controller.contextual(c,"yes",f.now));assertNull(f.request);
    }
    @Test void changeBeforeConfirmationRequiresReselectionNotSilentAssessment() {
        var f=new OfferingFixture();f.selected();f.repo.slots.get(f.repo.p).set(0,new ItemStack(Items.DIRT));f.follow("yes");
        assertNull(f.request);assertTrue(f.messages.getLast().contains("choose the repository again"));
    }
    @Test void changeDuringAsyncWorkNeverPublishesOldAssessment() {
        var f=new OfferingFixture();f.selected();f.follow("yes");f.repo.slots.get(f.repo.p).set(0,new ItemStack(Items.DIRT));f.controller.tick();
        assertTrue(f.messages.getLast().contains("choose the repository again"));assertFalse(f.messages.stream().anyMatch(s->s.contains("only an assessment")));
    }
    @Test void catalogueChangeBeforePublicationRequiresReselection() {
        var f=new OfferingFixture();f.selected();f.follow("yes");f.verification=new OfferingConversation.Assessment("STALE","b".repeat(64));
        f.controller.tick();f.controller.tick();assertTrue(f.messages.getLast().contains("choose the repository again"));
    }
    @Test void cancelledSessionRejectsDelayedResults() {
        var f=new OfferingFixture();f.selected();f.follow("yes");f.controller.invalidate(OfferingFixture.PLAYER);int count=f.messages.size();
        f.controller.tick();f.controller.tick();assertEquals(count,f.messages.size());
    }
    @ParameterizedTest @ValueSource(strings={"PROHIBITED","UNRESOLVED","UNAVAILABLE"})
    void failuresAreShortQualitativeAndPrivateDataFree(String result) {
        var f=new OfferingFixture();f.result=new OfferingConversation.Assessment(result,"");f.selected();f.follow("yes");f.controller.tick();
        String message=f.messages.getLast();assertTrue(message.contains("Nothing was taken"));
        for(String privateText:List.of("DE","catalogue","/Users/","a".repeat(64)))assertFalse(message.contains(privateText));
    }
    @Test void queueFailureIsSafeAndConsentNeverMeansAReservation() {
        var f=new OfferingFixture();f.available=false;f.selected();f.follow("yes");assertTrue(f.messages.getLast().contains("can't assess"));
        assertEquals(1,f.repo.slots.get(f.repo.p).getFirst().getCount());
    }
    @Test void unsupportedRepositoryReferenceAsksClarificationWithoutInventoryOrAssessment() {
        var f=new OfferingFixture();f.addressed("Athena, I have an offering");f.follow("my inventory");
        assertTrue(f.messages.getLast().contains("Look at a chest or barrel"));assertEquals(0,f.repo.reads);assertNull(f.request);
    }
    @Test void mismatchedVerificationFingerprintCannotAuthorizeEvenWithPositiveStatus() {
        var f=new OfferingFixture();f.selected();f.follow("yes");f.verification=new OfferingConversation.Assessment("VALUED","b".repeat(64));
        f.controller.tick();f.controller.tick();assertTrue(f.messages.getLast().contains("choose the repository again"));
    }
    @Test void changedPrivateComponentsAreNotHiddenBySanitizedAssessment() {
        var f=new OfferingFixture();f.selected();
        f.repo.slots.get(f.repo.p).getFirst().set(net.minecraft.core.component.DataComponents.CUSTOM_NAME,net.minecraft.network.chat.Component.literal("PRIVATE_CANARY"));
        f.follow("yes");assertNull(f.request);assertFalse(f.messages.toString().contains("PRIVATE_CANARY"));
    }
    @Test void invalidationCannotUseOnlyAClaimedPlayerUuidOrADifferentConnection() {
        var f=new OfferingFixture();f.selected();var source=f.context.source();
        var claimed=new InteractionIngress.SourceFacts(true,true,true,source.playerId(),source.playerName(),source.worldId(),source.player(),new Object());
        f.controller.invalidateSource(claimed);
        f.controller.otherPublication(claimed,FirstReplyScheduler.PublicationResult.SUBMITTED);
        f.follow("yes");assertNotNull(f.request);
    }
    @Test void malformedCompanionReceiptIsNeverTrusted() {
        assertEquals("UNAVAILABLE",org.worldspeaker.economy.RepositoryAssessmentBridge.decode("{\"status\":\"VALUED\",\"context\":\"\"}").status());
        assertEquals("UNAVAILABLE",org.worldspeaker.economy.RepositoryAssessmentBridge.decode("{\"status\":\"VALUED\",\"context\":\""+"a".repeat(64)+"\",\"price\":999}").status());
    }
}
