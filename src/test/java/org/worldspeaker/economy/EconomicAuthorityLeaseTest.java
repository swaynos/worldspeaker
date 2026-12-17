package org.worldspeaker.economy;

import java.util.Map;
import org.junit.jupiter.api.Test;
import static org.junit.jupiter.api.Assertions.*;
import static org.worldspeaker.economy.ExchangeEconomy.*;

/** Pure economic-state tests: no Minecraft world, server, client or provider. */
class EconomicAuthorityLeaseTest {
    private static final String A="a".repeat(64), B="b".repeat(64), DIAMOND="minecraft:diamond";
    static Snapshot data(String revision,String value) {
        return new Snapshot(revision,Map.of(DIAMOND,new Price(Value.parse(value),true,true)));
    }
    @Test void aRefreshAfterAnUnobservedFreshnessGapCannotRenewAnOldGrant() {
        var authority=new ExchangeEconomy(100);authority.adopt(data(A,"1"),10,10);
        var old=authority.current(10);
        authority.adopt(data(A,"1"),120,120);
        assertFalse(authority.authorizes(old,120),"an elapsed lease must be revoked even if no reader noticed its expiry");
        assertNotSame(old,authority.current(120));
    }
    @Test void reusingAnInputObjectAfterFailureDoesNotResurrectItsOldAuthority() {
        var authority=new ExchangeEconomy(100);var input=data(A,"1");authority.adopt(input,10,10);
        var old=authority.current(10);authority.adopt(null,20,20);authority.adopt(input,30,30);
        assertFalse(authority.authorizes(old,30),"immutable catalogue data must not also serve as a reusable authority token");
        assertNotSame(old,authority.current(30));
    }
    @Test void policyRollbackCannotResurrectAPreviousGeneration() {
        var authority=new ExchangeEconomy(100);var input=data(A,"1");authority.adopt(input,10,10);
        var old=authority.current(10);authority.adopt(data(B,"2"),20,20);authority.adopt(input,30,30);
        assertFalse(authority.authorizes(old,30),"returning to a previous catalogue requires a new grant generation");
    }
    @Test void conflictingValuesAreDetectedEvenAfterAnUnavailableInterval() {
        var authority=new ExchangeEconomy(100);authority.adopt(data(A,"1"),10,10);
        authority.adopt(null,20,20);authority.adopt(data(A,"2"),30,30);
        assertNull(authority.current(30),"a catalogue identifier must remain immutable across availability gaps");
    }
    @Test void anOlderRefreshCannotReplaceANewerAdoptedRevision() {
        var authority=new ExchangeEconomy(100);authority.adopt(data(A,"1"),10,10);
        authority.adopt(data(B,"2"),30,30);authority.adopt(data(A,"1"),20,40);
        assertNull(authority.current(40),"out-of-order results must fail closed rather than rolling economic authority backwards");
    }
    @Test void poisoningASecondRevisionDoesNotForgetAnEarlierConflict() {
        var authority=new ExchangeEconomy(100);authority.adopt(data(A,"1"),10,10);
        authority.adopt(data(A,"2"),20,20);authority.adopt(data(B,"1"),30,30);
        authority.adopt(data(B,"2"),40,40);authority.adopt(data(A,"1"),50,50);
        assertNull(authority.current(50),"conflicting revision identities remain quarantined for the service lifetime");
    }
    @Test void healthyRefreshPreservesOnlyTheCurrentOwnersLease() {
        var authority=new ExchangeEconomy(100);var input=data(A,"1/2");authority.adopt(input,10,10);
        var lease=authority.current(10);authority.adopt(data(A,"2/4"),20,20);
        assertSame(lease,authority.current(20));assertEquals(1,lease.generation());
        var other=new ExchangeEconomy(100);other.adopt(input,20,20);
        assertFalse(other.authorizes(lease,20));assertTrue(authority.authorizes(lease,20));
        assertEquals(input,lease.snapshot());
        assertThrows(UnsupportedOperationException.class,()->lease.snapshot().values().clear());
    }
    @Test void revisionHistoryIsBoundedWithoutEvictingAQuarantine() {
        var authority=new ExchangeEconomy(100,2);authority.adopt(data(A,"1"),10,10);
        authority.adopt(data(B,"1"),20,20);authority.adopt(data("c".repeat(64),"1"),30,30);
        assertEquals(State.REVISION_LIMIT,authority.status(30).state());assertNull(authority.current(30));
        authority.adopt(data(A,"1"),40,40);assertNull(authority.current(40));
        assertEquals(2,authority.status(40).knownRevisions());
        assertThrows(IllegalArgumentException.class,()->new ExchangeEconomy(100,0));
    }
    @Test void aClosedOwnerCannotBeReactivatedWithPreviouslyValidPrices() {
        var authority=new ExchangeEconomy(100);var input=data(A,"1");authority.adopt(input,10,10);
        var old=authority.current(10);authority.close();authority.adopt(input,20,20);
        assertNull(authority.current(20));assertFalse(authority.authorizes(old,20));
        assertEquals(State.CLOSED,authority.status(20).state());
    }
    @Test void effectiveStatusContainsOnlyTheAdoptedIdentityAndFiniteLeaseFacts() {
        var authority=new ExchangeEconomy(100);assertEquals(State.STARTING,authority.status(0).state());
        authority.adopt(data(A,"1/3"),10,10);var status=authority.status(20);
        assertEquals(State.ACTIVE,status.state());assertEquals(A,status.context());
        assertEquals(1,status.generation());assertEquals(10,status.ageNanos());
        assertFalse(status.toString().contains("1/3"));
        assertEquals(State.STALE,authority.status(110).state());assertNull(authority.status(110).context());
    }
    @Test void changedEligibilityCannotHideBehindAnUnchangedRevision() {
        var authority=new ExchangeEconomy(100);authority.adopt(data(A,"1"),10,10);
        authority.adopt(new Snapshot(A,Map.of(DIAMOND,new Price(Value.parse("1"),true,false))),20,20);
        assertEquals(State.REVISION_CONFLICT,authority.status(20).state());assertNull(authority.current(20));
    }
    @Test void observingClockReversalOrADuplicateRefreshRevokesTheLease() {
        var authority=new ExchangeEconomy(100);authority.adopt(data(A,"1"),10,10);
        var old=authority.current(10);assertNull(authority.current(9));assertFalse(authority.authorizes(old,10));
        authority.adopt(data(A,"1"),20,20);old=authority.current(20);
        authority.adopt(data(A,"1"),20,30);assertNull(authority.current(30));
        assertFalse(authority.authorizes(old,30));assertEquals(State.OUT_OF_ORDER,authority.status(30).state());
    }

    @Test void aSlowOperatorReadDoesNotReceiveANewFreshnessBudgetOnCompletion() {
        var clock=new java.util.concurrent.atomic.AtomicLong(10);
        var sample=ExchangeEconomyPoller.sample(()->{clock.set(120);return data(A,"1");},clock::get);
        assertEquals(10,sample.observed());
        var authority=new ExchangeEconomy(100);authority.adopt(sample.snapshot(),sample.observed(),clock.get());
        assertNull(authority.current(clock.get()));assertEquals(State.STALE,authority.status(clock.get()).state());
    }

}
