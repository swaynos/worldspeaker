package org.worldspeaker.administration;

import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonPrimitive;
import com.mojang.serialization.JsonOps;
import net.minecraft.SharedConstants;
import net.minecraft.nbt.CompoundTag;
import net.minecraft.nbt.ListTag;
import net.minecraft.nbt.NbtAccounter;
import net.minecraft.nbt.NbtIo;
import net.minecraft.nbt.NbtOps;
import net.minecraft.server.MinecraftServer;
import net.minecraft.server.level.ServerLevel;
import net.minecraft.world.level.ChunkPos;
import net.minecraft.world.level.LevelSettings;
import net.minecraft.world.level.chunk.LevelChunk;
import net.minecraft.world.level.chunk.storage.SerializableChunkData;
import net.minecraft.world.level.storage.LevelData;
import net.minecraft.world.level.storage.LevelResource;
import net.minecraft.world.level.storage.TagValueInput;
import net.minecraft.util.ProblemReporter;
import org.worldspeaker.administration.mixin.ServerStorageAccessor;
import java.io.ByteArrayInputStream;
import java.io.DataInputStream;
import java.io.EOFException;
import java.io.IOException;
import java.io.InputStream;
import java.nio.ByteBuffer;
import java.nio.channels.FileChannel;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.StandardOpenOption;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.HexFormat;
import java.util.List;
import java.util.TreeMap;
import java.util.TreeSet;
import java.util.WeakHashMap;
import java.util.zip.GZIPInputStream;
import java.util.zip.InflaterInputStream;

/** Service-owned native flush with independently read metadata/block-state samples. */
public final class WorldSaveAccess {
    private WorldSaveAccess() {}
    private record ChunkWitness(ServerLevel level, ChunkPos pos, CompoundTag blocks) {}
    private record Witness(long revision, LevelData.RespawnData spawn, LevelSettings.DifficultySettings difficulty,
                           List<ChunkWitness> chunks, List<String> dimensions, boolean returned) {}
    private static final WeakHashMap<MinecraftServer,Witness> PREPARED = new WeakHashMap<>();
    private static final WeakHashMap<MinecraftServer,Witness> LAST = new WeakHashMap<>();
    static void validate(JsonObject args) {
        if (args == null || !args.keySet().isEmpty()) throw new IllegalArgumentException();
    }
    private static long revision(MinecraftServer server) {
        long value = ((WorldSaveRevisionAccess) server).worldspeakerAdministration$saveRevision();
        if (value == Long.MAX_VALUE) throw new IllegalArgumentException("save revision exhausted");
        return value;
    }
    private static List<String> dimensions(MinecraftServer server) {
        var result = new ArrayList<String>();
        for (var level : server.getAllLevels()) result.add(level.dimension().identifier().toString());
        Collections.sort(result);
        if (result.isEmpty() || result.size() > 16) throw new IllegalArgumentException("save dimension capacity");
        return result;
    }
    static JsonObject snapshot(MinecraftServer server, JsonObject args, JsonObject target, String epoch) {
        validate(args);
        if (!server.isSameThread()) throw new IllegalArgumentException();
        JsonObject state = new JsonObject();
        state.addProperty("scope","server"); state.addProperty("serverEpoch",epoch); state.addProperty("revision",revision(server));
        JsonArray levels = new JsonArray(); dimensions(server).forEach(levels::add); state.add("dimensions",levels);
        boolean enabled = !SharedConstants.DEBUG_DONT_SAVE_WORLD;
        for (var level : server.getAllLevels()) enabled &= !level.noSave;
        state.addProperty("savingEnabled",enabled);
        JsonObject policy = new JsonObject(); policy.addProperty("mode","service_owned_job"); policy.addProperty("maxQueueMillis",300000);
        state.add("maintenance",policy);
        JsonObject result = new JsonObject(); result.add("target",target.deepCopy()); result.add("state",state); return result;
    }
    private static CompoundTag blocks(CompoundTag chunk) {
        var ordered = new TreeMap<Integer,CompoundTag>();
        var sections = chunk.getListOrEmpty(SerializableChunkData.SECTIONS_TAG);
        for (int i=0;i<sections.size();i++) {
            var section = sections.getCompoundOrEmpty(i);
            if (!section.contains("block_states")) continue;
            int y=section.getByteOr("Y",(byte)0);
            CompoundTag row = new CompoundTag();
            row.putInt("Y",y); row.put("block_states",section.getCompoundOrEmpty("block_states").copy());
            if (ordered.put(y,row) != null) throw new IllegalArgumentException("duplicate block section");
        }
        if (ordered.isEmpty() || ordered.size()>512) throw new IllegalArgumentException("block witness unavailable");
        ListTag list = new ListTag(); ordered.values().forEach(list::add);
        CompoundTag result = new CompoundTag(); result.put("sections",list); return result;
    }
    static void prepare(MinecraftServer server, JsonObject state) {
        PREPARED.remove(server);
        if (!server.isSameThread() || !state.get("savingEnabled").getAsBoolean() || SharedConstants.DEBUG_DONT_SAVE_WORLD)
            throw new IllegalArgumentException("saving disabled");
        for (var level : server.getAllLevels()) if (level.noSave) throw new IllegalArgumentException("dimension saving disabled");
        var chunks = new ArrayList<ChunkWitness>();
        var levels = new ArrayList<ServerLevel>(); server.getAllLevels().forEach(levels::add);
        levels.sort(Comparator.comparing(level -> level.dimension().identifier().toString()));
        for (var level : levels) {
            if (chunks.size() >= 4) break;
            LevelChunk selected = null;
            for (var player : server.getPlayerList().getPlayers()) if (player.level()==level) {
                var pos=player.chunkPosition(); selected=level.getChunkSource().getChunkNow(pos.x(),pos.z());
                if (selected != null) break;
            }
            if (selected==null) selected=level.getChunkSource().getChunkNow(0,0);
            if (selected!=null) chunks.add(new ChunkWitness(level,selected.getPos(),
                    blocks(SerializableChunkData.copyOf(level,selected).write())));
        }
        if (chunks.isEmpty()) throw new IllegalArgumentException("no loaded block witness");
        var world=server.getWorldData();
        PREPARED.put(server,new Witness(revision(server),world.overworldData().getRespawnData(),
                new LevelSettings.DifficultySettings(world.getDifficulty(),world.isHardcore(),world.isDifficultyLocked()),
                List.copyOf(chunks),dimensions(server),false));
    }
    static void apply(MinecraftServer server) {
        var witness=PREPARED.remove(server);
        if (witness==null || witness.revision!=revision(server) || !witness.dimensions.equals(dimensions(server)))
            throw new IllegalArgumentException("save preparation unavailable");
        for (var level:server.getAllLevels()) if(level.noSave) throw new IllegalArgumentException("saving disabled");
        if (SharedConstants.DEBUG_DONT_SAVE_WORLD) throw new IllegalArgumentException("saving disabled");
        // No force: respect the saving policy checked before final admission.
        boolean returned=server.saveEverything(true,true,false);
        LAST.put(server,new Witness(revision(server),witness.spawn,witness.difficulty,witness.chunks,witness.dimensions,returned));
        if (!returned) throw new IllegalArgumentException("native flush did not complete");
    }
    private static void read(FileChannel file, ByteBuffer target, long offset) throws IOException {
        while (target.hasRemaining()) {
            int n=file.read(target,offset);
            if(n<=0)throw new EOFException("bounded region read"); offset+=n;
        }
        target.flip();
    }
    private static CompoundTag savedChunk(MinecraftServer server, ChunkWitness witness) throws Exception {
        var directory=((ServerStorageAccessor)server).worldspeakerAdministration$storage()
                .getDimensionPath(witness.level.dimension()).resolve("region");
        var pos=witness.pos;
        var path=directory.resolve("r."+Math.floorDiv(pos.x(),32)+"."+Math.floorDiv(pos.z(),32)+".mca").toAbsolutePath().normalize();
        if(!Files.isRegularFile(path,LinkOption.NOFOLLOW_LINKS)||!path.equals(path.toRealPath())||
                ((Number)Files.getAttribute(path,"unix:nlink",LinkOption.NOFOLLOW_LINKS)).longValue()!=1)
            throw new IOException("unsafe region witness");
        try(var file=FileChannel.open(path,StandardOpenOption.READ,LinkOption.NOFOLLOW_LINKS)){
            if(file.size()<8192||file.size()>1024L*1024*1024)throw new IOException("region capacity");
            var location=ByteBuffer.allocate(4);
            read(file,location,4L*(Math.floorMod(pos.x(),32)+32*Math.floorMod(pos.z(),32)));
            int entry=location.getInt(),sector=entry>>>8,count=entry&255;
            long offset=sector*4096L;
            if(sector<2||count==0||offset+5>file.size())throw new IOException("region sector unavailable");
            var header=ByteBuffer.allocate(5);read(file,header,offset);
            int length=header.getInt(),compression=header.get()&255;
            if(length<2||length>count*4096-4||offset+4+length>file.size()||compression<1||compression>3)
                throw new IOException("unsupported or oversized region witness");
            var payload=ByteBuffer.allocate(length-1);read(file,payload,offset+5);
            InputStream bytes=new ByteArrayInputStream(payload.array());
            try(var stream=new DataInputStream(compression==1?new GZIPInputStream(bytes):
                    compression==2?new InflaterInputStream(bytes):bytes)){
                var tag=NbtIo.read(stream,NbtAccounter.create(16*1024*1024));
                if(tag.getIntOr("xPos",Integer.MIN_VALUE)!=pos.x()||tag.getIntOr("zPos",Integer.MIN_VALUE)!=pos.z())
                    throw new IOException("region coordinate mismatch");
                return blocks(tag);
            }
        }
    }
    private static String canonical(JsonElement value) {
        if(value.isJsonObject()){
            var keys=new TreeSet<>(value.getAsJsonObject().keySet());var parts=new ArrayList<String>();
            for(String key:keys)parts.add(new JsonPrimitive(key)+":"+canonical(value.getAsJsonObject().get(key)));
            return "{"+String.join(",",parts)+"}";
        }
        if(value.isJsonArray()){
            var parts=new ArrayList<String>();for(var element:value.getAsJsonArray())parts.add(canonical(element));
            return "["+String.join(",",parts)+"]";
        }
        return value.toString();
    }
    private static String hash(CompoundTag value) throws Exception {
        var json=NbtOps.INSTANCE.convertTo(JsonOps.INSTANCE,value);
        return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(canonical(json).getBytes(StandardCharsets.UTF_8)));
    }
    static JsonObject observation(MinecraftServer server) throws Exception {
        JsonObject result=new JsonObject();result.addProperty("scope","server");result.addProperty("revision",revision(server));
        var witness=LAST.get(server);result.addProperty("hasSaveWitness",witness!=null);
        if(witness==null)return result;
        var file=server.getWorldPath(LevelResource.LEVEL_DATA_FILE);
        if(!Files.isRegularFile(file,LinkOption.NOFOLLOW_LINKS)||Files.size(file)>8*1024*1024)
            throw new IOException("saved metadata unavailable");
        var data=NbtIo.readCompressed(file,NbtAccounter.create(16*1024*1024)).getCompoundOrEmpty("Data");
        var input=TagValueInput.create(ProblemReporter.DISCARDING,server.registryAccess(),data);
        boolean metadata=witness.spawn.equals(input.read("spawn",LevelData.RespawnData.CODEC).orElseThrow())&&
                witness.difficulty.equals(input.read("difficulty_settings",LevelSettings.DifficultySettings.CODEC).orElseThrow());
        if(Boolean.getBoolean("worldspeaker.fixture.players")&&!metadata)
            System.err.println("WS-SAVE-FIXTURE metadata comparison failed");
        JsonArray chunks=new JsonArray();
        for(var chunk:witness.chunks){
            var saved=savedChunk(server,chunk);JsonObject row=new JsonObject();
            row.addProperty("dimension",chunk.level.dimension().identifier().toString());
            row.addProperty("x",chunk.pos.x());row.addProperty("z",chunk.pos.z());
            row.addProperty("liveBlockHash",hash(chunk.blocks));row.addProperty("savedBlockHash",hash(saved));
            row.addProperty("verified",chunk.blocks.equals(saved));chunks.add(row);
            if(Boolean.getBoolean("worldspeaker.fixture.players")&&!chunk.blocks.equals(saved))
                System.err.println("WS-SAVE-FIXTURE block-state comparison failed: "+chunk.level.dimension().identifier());
        }
        result.addProperty("witnessRevision",witness.revision);result.addProperty("nativeFlushReturned",witness.returned);
        result.addProperty("metadataVerified",metadata);result.add("chunkWitnesses",chunks);
        JsonArray dimensions=new JsonArray();witness.dimensions.forEach(dimensions::add);result.add("savedDimensions",dimensions);
        result.addProperty("allChunksIndependentlyVerified",false);
        return result;
    }
    static boolean achieved(JsonObject observed) {
        return observed.get("hasSaveWitness").getAsBoolean()&&observed.get("nativeFlushReturned").getAsBoolean()&&
                observed.get("metadataVerified").getAsBoolean()&&observed.get("revision").equals(observed.get("witnessRevision"))&&
                !observed.getAsJsonArray("chunkWitnesses").isEmpty()&&
                observed.getAsJsonArray("chunkWitnesses").asList().stream().allMatch(row->row.getAsJsonObject().get("verified").getAsBoolean());
    }
}
