package org.worldspeaker.economy;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import java.nio.file.*;
import java.nio.file.attribute.PosixFilePermissions;
import java.time.*;
import java.util.UUID;
import java.util.concurrent.*;
import static org.junit.jupiter.api.Assertions.*;
import static org.worldspeaker.economy.ExchangeJournal.*;
import static org.worldspeaker.economy.ExchangeJournal.Effect.*;

class ExchangeJournalTest {
    @TempDir Path temp;
    static final UUID player = new UUID(1,2), event = new UUID(3,4);
    static final Clock now = Clock.fixed(Instant.ofEpochMilli(100), ZoneOffset.UTC);
    static Terms terms(long revision) {
        return new Terms(new UUID(5,6),player,new UUID(7,8),revision,200,"world","character",
                "fixture:chest:1,2,3","a".repeat(64),"b".repeat(64),"fixture-payment-"+revision,"fixture-reward");
    }
    Path directory() throws Exception {
        return Files.createDirectory(temp.toRealPath().resolve("journal"),PosixFilePermissions.asFileAttribute(PosixFilePermissions.fromString("rwx------")));
    }
    @Test void consentIsNotInspectionAndCannotFollowChangedTerms() throws Exception {
        var dir=directory();var a=terms(1);var b=terms(2);
        try(var j=new ExchangeJournal(dir,now)) {
            j.propose(a);
            assertThrows(IllegalArgumentException.class,()->j.accept(a,player,event,Consent.INSPECTION));
            assertThrows(IllegalArgumentException.class,()->j.accept(a,UUID.randomUUID(),event,Consent.EXCHANGE));
            assertFalse(j.begin(a,player,PAYMENT));
            var accepted=j.accept(a,player,event,Consent.EXCHANGE);
            assertEquals(accepted,j.accept(a,player,event,Consent.EXCHANGE));
            j.propose(b);
            assertThrows(IllegalArgumentException.class,()->j.begin(a,player,PAYMENT));
            assertFalse(j.begin(b,player,PAYMENT));
        }
        try(var j=new ExchangeJournal(dir,now)) {
            assertThrows(IllegalStateException.class,()->j.accept(b,player,event,Consent.EXCHANGE));
            j.accept(b,player,UUID.randomUUID(),Consent.EXCHANGE);
            assertEquals(j.cancel(b,player),j.cancel(b,player));
        }
        try(var j=new ExchangeJournal(dir,now)) {
            assertEquals(Stage.CANCELLED,j.propose(b).stage());
            assertFalse(j.begin(b,player,PAYMENT));assertFalse(j.begin(b,player,REWARD));
        }
    }
    @Test void expiryAndCorruptionFailClosed() throws Exception {
        var dir=directory();var a=terms(1);
        try(var j=new ExchangeJournal(dir,now)) {
            j.propose(a);j.accept(a,player,event,Consent.EXCHANGE);
            assertThrows(java.nio.channels.OverlappingFileLockException.class,()->new ExchangeJournal(dir,now));
        }
        try(var j=new ExchangeJournal(dir,Clock.offset(now,Duration.ofMillis(100)))) {
            assertThrows(IllegalStateException.class,()->j.begin(a,player,PAYMENT));
        }
        Files.writeString(dir.resolve(a.transaction()+".exchange"),"truncated");
        assertThrows(java.io.IOException.class,()->new ExchangeJournal(dir,now));
    }
    @Test void concurrentDuplicateHasOneWinner() throws Exception {
        try(var j=new ExchangeJournal(directory(),now);var pool=Executors.newFixedThreadPool(8)) {
            var a=terms(1);j.propose(a);j.accept(a,player,event,Consent.EXCHANGE);
            assertFalse(j.begin(a,player,REWARD));
            int winners=0;
            for(var result:pool.invokeAll(java.util.Collections.<Callable<Boolean>>nCopies(32,()->j.begin(a,player,PAYMENT))))
                if(result.get())winners++;
            assertEquals(1,winners);
        }
    }
    // A real child JVM exits without close/finally. Marker files stand in for durable world effects.
    public static void main(String[] args) throws Exception {
        var dir=Path.of(args[0]);int stop=Integer.parseInt(args[1]);var a=terms(1);
        var j=new ExchangeJournal(dir,now);j.propose(a);j.accept(a,player,event,Consent.EXCHANGE);
        if(stop==0)Runtime.getRuntime().halt(70);
        if(!j.begin(a,player,PAYMENT))throw new IllegalStateException();
        if(stop==1)Runtime.getRuntime().halt(71);
        Files.createFile(dir.resolve("paid"));
        if(stop==2)Runtime.getRuntime().halt(72);
        j.confirm(a,PAYMENT,"payment-proof");
        if(stop==3)Runtime.getRuntime().halt(73);
        if(!j.begin(a,player,REWARD))throw new IllegalStateException();
        if(stop==4)Runtime.getRuntime().halt(74);
        Files.createFile(dir.resolve("rewarded"));
        if(stop==5)Runtime.getRuntime().halt(75);
        j.confirm(a,REWARD,"reward-proof");Runtime.getRuntime().halt(76);
    }
    @ParameterizedTest @ValueSource(ints={0,1,2,3,4,5,6})
    void restartAfterAbruptExit(int stop) throws Exception {
        var dir=directory();var a=terms(1);
        String cp=Path.of(getClass().getProtectionDomain().getCodeSource().getLocation().toURI())+java.io.File.pathSeparator+
                Path.of(ExchangeJournal.class.getProtectionDomain().getCodeSource().getLocation().toURI());
        var child=new ProcessBuilder(Path.of(System.getProperty("java.home"),"bin/java").toString(),"-cp",cp,
                getClass().getName(),dir.toString(),String.valueOf(stop)).redirectErrorStream(true).start();
        try {assertTrue(child.waitFor(10,TimeUnit.SECONDS));assertEquals(70+stop,child.exitValue(),new String(child.getInputStream().readAllBytes()));}
        finally {child.destroyForcibly();}
        try(var j=new ExchangeJournal(dir,now)) {
            assertEquals(stop>=2,Files.exists(dir.resolve("paid")));assertEquals(stop>=5,Files.exists(dir.resolve("rewarded")));
            assertEquals(stop>0&&stop<6?1:0,j.recovery().size());
            assertEquals(a,j.get(a.transaction()).terms());
            if(stop==0){j.cancel(a,player);return;}
            assertThrows(IllegalStateException.class,()->j.cancel(a,player));
            assertFalse(j.begin(a,player,PAYMENT));
            if(stop==1){assertFalse(j.begin(a,player,REWARD));return;}
            if(stop==2)j.confirm(a,PAYMENT,"payment-proof");
            assertEquals(stop==2||stop==3,j.begin(a,player,REWARD));
            if(stop>=5){assertEquals(Stage.COMPLETED,j.confirm(a,REWARD,"reward-proof").stage());assertTrue(j.recovery().isEmpty());}
            assertFalse(j.begin(a,player,REWARD));
        }
    }
}
