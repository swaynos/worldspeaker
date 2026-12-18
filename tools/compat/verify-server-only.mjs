import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { inflateRawSync } from 'node:zlib';
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads';

const MAX_JAR_BYTES = 32 * 1024 * 1024;
const MAX_ENTRIES = 4096;
const MAX_ENTRY_BYTES = 8 * 1024 * 1024;
const MAX_TOTAL_UNCOMPRESSED_BYTES = 64 * 1024 * 1024;
const MAX_CLASS_BYTES = 2 * 1024 * 1024;
const MAX_CLASS_COUNT = 1024;
const MAX_CONSTANT_POOL_COUNT = 8192;
const MAX_CONSTANT_UTF8_BYTES = 0xffff;
const MAX_VERIFY_MILLIS = 15_000;
const MAIN_ENTRYPOINT = 'org.worldspeaker.WorldspeakerServer';
const SERVER_OUTPUT_MIXIN_CONFIG = 'worldspeaker.mixins.json';
const PRIVATE_FILE_READER_RESOURCE = 'org/worldspeaker/compat/private-file-reader.mjs';
const PRIVATE_FILE_READER_SHA256 = 'bd7840e4504ec00998fa7df69580eb7bfda59df992bfd19112e5bc92a9990d3d';
const SERVER_OUTPUT_MIXIN_CLASS = 'org/worldspeaker/mixin/ServerCommandSourceOutputAccessor';
const SERVER_OUTPUT_MIXIN_ENTRY = `${SERVER_OUTPUT_MIXIN_CLASS}.class`;
const REVIEWED_MIXIN_ENTRIES = Object.freeze([
  SERVER_OUTPUT_MIXIN_ENTRY,
  'org/worldspeaker/mixin/ChatMessageC2SPacketCaptureMixin.class',
  'org/worldspeaker/mixin/CommandExecutionC2SPacketCaptureMixin.class',
  'org/worldspeaker/mixin/ChatCommandSignedC2SPacketCaptureMixin.class',
  'org/worldspeaker/mixin/SignedMessageCaptureMixin.class',
  'org/worldspeaker/mixin/ServerPlayNetworkHandlerInvocationMixin.class',
].sort());
const ALLOWED_MIXIN_API_CLASSES = new Set([
  'org/spongepowered/asm/mixin/Mixin',
  'org/spongepowered/asm/mixin/Unique',
  'org/spongepowered/asm/mixin/gen/Accessor',
  'org/spongepowered/asm/mixin/injection/At',
  'org/spongepowered/asm/mixin/injection/Inject',
  'org/spongepowered/asm/mixin/injection/ModifyArgs',
  'org/spongepowered/asm/mixin/injection/invoke/arg/Args',
  'org/spongepowered/asm/mixin/injection/callback/CallbackInfo',
  'org/spongepowered/asm/mixin/injection/callback/CallbackInfoReturnable',
]);
const REVIEWED_MIXIN_NAMES = Object.freeze([
  'ServerCommandSourceOutputAccessor',
  'ChatMessageC2SPacketCaptureMixin',
  'CommandExecutionC2SPacketCaptureMixin',
  'ChatCommandSignedC2SPacketCaptureMixin',
  'SignedMessageCaptureMixin',
  'ServerPlayNetworkHandlerInvocationMixin',
]);
const REPOSITORY_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

// Reviewed server API surface for Minecraft 26.3's native official namespace.
// Every member includes its exact owner and descriptor. There is deliberately
// no intermediary/Yarn fallback and no package-wide Minecraft permission.
const ALLOWED_API_CLASSES = new Set([
  // Exact reviewed 26.3 read-only world-repository surface, not inventory/transfer APIs.
  'net/minecraft/world/CompoundContainer',
  'net/minecraft/world/Container',
  'net/minecraft/world/RandomizableContainer',
  'net/minecraft/world/entity/player/Player',
  'net/minecraft/world/level/LevelAccessor',
  'net/minecraft/world/level/block/Block',
  'net/minecraft/world/level/block/ChestBlock',
  'net/minecraft/nbt/ListTag',
  'net/minecraft/nbt/Tag',
  'net/minecraft/server/level/ChunkMap',
  'net/minecraft/world/level/block/entity/BlockEntityType',
  'net/minecraft/world/level/chunk/LevelChunk',
  'net/minecraft/world/level/block/entity/BaseContainerBlockEntity',
  'net/minecraft/world/level/block/entity/BlockEntity',
  'net/minecraft/world/level/block/state/BlockState',
  'net/minecraft/world/level/block/state/properties/ChestType',
  'net/minecraft/world/level/block/state/properties/EnumProperty',
  'net/minecraft/world/level/block/state/properties/Property',
  'net/minecraft/world/phys/BlockHitResult',
  'net/minecraft/world/phys/HitResult',
  'net/minecraft/world/phys/HitResult$Type',

  // Reviewed 26.3 held-item read/typed container snapshot surface; no inventory writes.
  'net/minecraft/core/DefaultedRegistry',
  'net/minecraft/world/item/Items',
  'net/minecraft/core/component/DataComponentType',
  'net/minecraft/core/component/DataComponents',
  'net/minecraft/world/item/component/ItemContainerContents',
  'net/minecraft/world/item/ItemStackTemplate',
  'net/minecraft/world/item/component/BundleContents',

  'com/mojang/brigadier/Command',
  'com/mojang/brigadier/CommandDispatcher',
  'com/mojang/brigadier/arguments/ArgumentType',
  'com/mojang/brigadier/arguments/StringArgumentType',
  'com/mojang/brigadier/builder/ArgumentBuilder',
  'com/mojang/brigadier/builder/LiteralArgumentBuilder',
  'com/mojang/brigadier/builder/RequiredArgumentBuilder',
  'com/mojang/brigadier/context/CommandContext',
  'com/mojang/brigadier/exceptions/CommandSyntaxException',
  'com/mojang/brigadier/tree/LiteralCommandNode',
  'com/mojang/authlib/GameProfile',
  'net/fabricmc/api/ModInitializer',
  'net/fabricmc/fabric/api/command/v2/CommandRegistrationCallback',
  'net/fabricmc/fabric/api/event/Event',
  'net/fabricmc/fabric/api/event/lifecycle/v1/ServerLifecycleEvents',
  'net/fabricmc/fabric/api/event/lifecycle/v1/ServerLifecycleEvents$ServerStarted',
  'net/fabricmc/fabric/api/event/lifecycle/v1/ServerLifecycleEvents$ServerStopping',
  'net/fabricmc/fabric/api/entity/event/v1/ServerEntityLevelChangeEvents',
  'net/fabricmc/fabric/api/entity/event/v1/ServerEntityLevelChangeEvents$AfterPlayerChange',
  'net/fabricmc/fabric/api/entity/event/v1/ServerLivingEntityEvents',
  'net/fabricmc/fabric/api/entity/event/v1/ServerLivingEntityEvents$AfterDeath',
  'net/fabricmc/fabric/api/entity/event/v1/ServerPlayerEvents',
  'net/fabricmc/fabric/api/entity/event/v1/ServerPlayerEvents$AfterRespawn',
  'net/fabricmc/fabric/api/event/lifecycle/v1/ServerTickEvents',
  'net/fabricmc/fabric/api/event/lifecycle/v1/ServerTickEvents$EndTick',
  'net/fabricmc/fabric/api/message/v1/ServerMessageEvents',
  'net/fabricmc/fabric/api/message/v1/ServerMessageEvents$ChatMessage',
  'net/fabricmc/fabric/api/networking/v1/ServerPlayConnectionEvents$Disconnect',
  'net/fabricmc/fabric/api/networking/v1/ServerPlayConnectionEvents$Join',
  'net/fabricmc/fabric/api/networking/v1/ServerPlayConnectionEvents',
  'net/fabricmc/fabric/api/networking/v1/PacketSender',
  'net/fabricmc/loader/api/FabricLoader',
  'net/fabricmc/loader/api/metadata/ModOrigin',
  'net/fabricmc/loader/api/metadata/ModOrigin$Kind',
  'net/fabricmc/loader/api/ModContainer',
  'net/fabricmc/loader/api/Version',
  'net/fabricmc/loader/api/metadata/ModMetadata',
  'net/minecraft/commands/CommandBuildContext',
  'net/minecraft/network/chat/FilterMask',
  'net/minecraft/network/chat/LastSeenMessages',
  'net/minecraft/network/chat/ChatType',
  'net/minecraft/network/chat/ChatType$Bound',
  'net/minecraft/network/DisconnectionDetails',
  'net/minecraft/network/chat/PlayerChatMessage',
  'net/minecraft/network/protocol/game/ServerboundChatPacket',
  'net/minecraft/network/protocol/game/ServerboundChatCommandPacket',
  'net/minecraft/network/protocol/game/ServerboundChatCommandSignedPacket',
  'net/minecraft/resources/ResourceKey',
  'net/minecraft/core/Holder',
  'net/minecraft/core/HolderSet',
  'net/minecraft/core/HolderSet$Named',
  'net/minecraft/core/NonNullList',
  'net/minecraft/core/Registry',
  'net/minecraft/server/MinecraftServer',
  'net/minecraft/server/players/PlayerList',
  'net/minecraft/core/RegistryAccess',
  'net/minecraft/core/RegistryAccess$Frozen',
  'net/minecraft/core/component/DataComponentPatch',
  'net/minecraft/core/registries/BuiltInRegistries',
  'net/minecraft/core/registries/Registries',
  'net/minecraft/tags/TagKey',
  'net/minecraft/world/item/Item',
  'net/minecraft/world/item/ItemStack',
  'net/minecraft/world/item/crafting/BlastingRecipe',
  'net/minecraft/world/item/crafting/CampfireCookingRecipe',
  'net/minecraft/world/item/crafting/CraftingInput',
  'net/minecraft/world/item/crafting/CraftingRecipe',
  'net/minecraft/world/item/crafting/Ingredient',
  'net/minecraft/world/item/crafting/PlacementInfo',
  'net/minecraft/world/item/crafting/Recipe',
  'net/minecraft/world/item/crafting/RecipeHolder',
  'net/minecraft/world/item/crafting/RecipeInput',
  'net/minecraft/world/item/crafting/RecipeManager',
  'net/minecraft/world/item/crafting/RecipeType',
  'net/minecraft/world/item/crafting/ShapedRecipe',
  'net/minecraft/world/item/crafting/ShapelessRecipe',
  'net/minecraft/world/item/crafting/SingleItemRecipe',
  'net/minecraft/world/item/crafting/SingleRecipeInput',
  'net/minecraft/world/item/crafting/SmeltingRecipe',
  'net/minecraft/world/item/crafting/SmokingRecipe',
  'net/minecraft/world/item/crafting/StonecutterRecipe',
  'net/minecraft/world/entity/Entity',
  'net/minecraft/world/entity/LivingEntity',
  'net/minecraft/world/damagesource/DamageSource',
  'net/minecraft/commands/Commands',
  'net/minecraft/commands/Commands$CommandSelection',
  'net/minecraft/commands/CommandSource',
  'net/minecraft/commands/CommandSourceStack',
  'net/minecraft/server/level/ServerLevel',
  'net/minecraft/server/level/ServerChunkCache',
  'net/minecraft/world/level/chunk/ChunkSource',
  'net/minecraft/core/Position',
  'net/minecraft/util/thread/BlockableEventLoop',
  'net/minecraft/server/network/ServerGamePacketListenerImpl',
  'net/minecraft/server/level/ServerPlayer',
  'net/minecraft/network/chat/MutableComponent',
  'net/minecraft/network/chat/Component',
  'net/minecraft/nbt/NbtIo',
  'net/minecraft/nbt/CompoundTag',
  'net/minecraft/core/HolderLookup',
  'net/minecraft/core/HolderLookup$Provider',
  'net/fabricmc/fabric/api/attachment/v1/AttachmentRegistry',
  'net/fabricmc/fabric/api/attachment/v1/AttachmentType',
  'net/minecraft/resources/Identifier',
  'net/minecraft/core/BlockPos',
  'net/minecraft/world/level/ChunkPos',
  'net/minecraft/world/phys/Vec3',
  'net/minecraft/core/Vec3i',
  'net/minecraft/world/level/Level',
  'net/minecraft/world/level/ItemLike',
  'net/minecraft/world/level/border/WorldBorder',
]);
const ALLOWED_API_MEMBERS = new Set([
  // Exact reviewed 26.3 read-only world-repository surface, not inventory/transfer APIs.
  'net/fabricmc/loader/api/FabricLoader#getAllMods()Ljava/util/Collection;',
  // Fabric Loader 0.20.1: read-only provenance for reviewed voice integration.
  'net/fabricmc/loader/api/ModContainer#getOrigin()Lnet/fabricmc/loader/api/metadata/ModOrigin;',
  'net/fabricmc/loader/api/metadata/ModOrigin#getKind()Lnet/fabricmc/loader/api/metadata/ModOrigin$Kind;',
  'net/fabricmc/loader/api/metadata/ModOrigin#getPaths()Ljava/util/List;',
  'net/fabricmc/loader/api/metadata/ModOrigin#getParentModId()Ljava/lang/String;',
  'net/fabricmc/loader/api/metadata/ModOrigin#getParentSubLocation()Ljava/lang/String;',
  'net/fabricmc/loader/api/metadata/ModOrigin$Kind#PATHLnet/fabricmc/loader/api/metadata/ModOrigin$Kind;',
  'net/fabricmc/loader/api/metadata/ModOrigin$Kind#NESTEDLnet/fabricmc/loader/api/metadata/ModOrigin$Kind;',
  'net/fabricmc/loader/api/ModContainer#getContainingMod()Ljava/util/Optional;',
  'net/fabricmc/loader/api/metadata/ModMetadata#getId()Ljava/lang/String;',
  'net/minecraft/core/BlockPos#<init>(III)V',
  'net/minecraft/core/registries/BuiltInRegistries#BLOCKLnet/minecraft/core/DefaultedRegistry;',
  'net/minecraft/server/level/ServerLevel#getBlockEntity(Lnet/minecraft/core/BlockPos;)Lnet/minecraft/world/level/block/entity/BlockEntity;',
  'net/minecraft/server/level/ServerLevel#getBlockState(Lnet/minecraft/core/BlockPos;)Lnet/minecraft/world/level/block/state/BlockState;',
  'net/minecraft/server/level/ServerLevel#isLoaded(Lnet/minecraft/core/BlockPos;)Z',
  'net/minecraft/server/level/ServerLevel#mayInteract(Lnet/minecraft/world/entity/Entity;Lnet/minecraft/core/BlockPos;)Z',
  'net/minecraft/server/level/ServerPlayer#blockInteractionRange()D',
  'net/minecraft/server/level/ServerPlayer#canInteractWithLevel()Z',
  'net/minecraft/server/level/ServerPlayer#getEyePosition()Lnet/minecraft/world/phys/Vec3;',
  'net/minecraft/server/level/ServerPlayer#getViewVector(F)Lnet/minecraft/world/phys/Vec3;',
  'net/minecraft/server/level/ServerPlayer#isWithinBlockInteractionRange(Lnet/minecraft/core/BlockPos;D)Z',
  'net/minecraft/server/level/ServerPlayer#mayInteract(Lnet/minecraft/server/level/ServerLevel;Lnet/minecraft/core/BlockPos;)Z',
  'net/minecraft/server/level/ServerPlayer#pick(DFZ)Lnet/minecraft/world/phys/HitResult;',
  'net/minecraft/world/CompoundContainer#contains(Lnet/minecraft/world/Container;)Z',
  'net/minecraft/world/Container#getItem(I)Lnet/minecraft/world/item/ItemStack;',
  'net/minecraft/world/RandomizableContainer#getLootTable()Lnet/minecraft/resources/ResourceKey;',
  // Reviewed against pinned 26.3: registry iteration and detached ItemStack planning.
  // Actual container effects still use the separately authorized transaction adapter.
  'net/minecraft/core/DefaultedRegistry#iterator()Ljava/util/Iterator;',
  'net/minecraft/world/item/ItemStack#<init>(Lnet/minecraft/world/level/ItemLike;I)V',
  'net/minecraft/world/item/ItemStack#shrink(I)V',
  'net/minecraft/world/item/ItemStack#grow(I)V',
  'net/minecraft/world/item/ItemStack#getMaxStackSize()I',
  'net/minecraft/world/item/ItemStack#copy()Lnet/minecraft/world/item/ItemStack;',
  'net/minecraft/world/item/ItemStack#hashStackList(Ljava/util/List;)I',
  'net/minecraft/world/item/ItemStack#matches(Lnet/minecraft/world/item/ItemStack;Lnet/minecraft/world/item/ItemStack;)Z',
  'net/minecraft/world/level/block/ChestBlock#TYPELnet/minecraft/world/level/block/state/properties/EnumProperty;',
  'net/minecraft/world/level/block/ChestBlock#getConnectedBlockPos(Lnet/minecraft/core/BlockPos;Lnet/minecraft/world/level/block/state/BlockState;)Lnet/minecraft/core/BlockPos;',
  'net/minecraft/world/level/block/ChestBlock#getContainer(Lnet/minecraft/world/level/block/ChestBlock;Lnet/minecraft/world/level/block/state/BlockState;Lnet/minecraft/world/level/Level;Lnet/minecraft/core/BlockPos;Z)Lnet/minecraft/world/Container;',
  'net/minecraft/world/level/block/ChestBlock#isChestBlockedAt(Lnet/minecraft/world/level/LevelAccessor;Lnet/minecraft/core/BlockPos;)Z',
  'net/minecraft/nbt/CompoundTag#copy()Lnet/minecraft/nbt/CompoundTag;',
  'net/minecraft/nbt/CompoundTag#getInt(Ljava/lang/String;)Ljava/util/Optional;',
  'net/minecraft/nbt/CompoundTag#getList(Ljava/lang/String;)Ljava/util/Optional;',
  'net/minecraft/nbt/ListTag#iterator()Ljava/util/Iterator;',
  'net/minecraft/server/level/ChunkMap#read(Lnet/minecraft/world/level/ChunkPos;)Ljava/util/concurrent/CompletableFuture;',
  'net/minecraft/server/level/ChunkMap#synchronize(Z)Ljava/util/concurrent/CompletableFuture;',
  'net/minecraft/server/level/ServerChunkCache#chunkMapLnet/minecraft/server/level/ChunkMap;',
  'net/minecraft/server/level/ServerChunkCache#getChunkNow(II)Lnet/minecraft/world/level/chunk/LevelChunk;',
  'net/minecraft/server/level/ServerLevel#registryAccess()Lnet/minecraft/core/RegistryAccess;',
  'net/minecraft/world/item/ItemStack#isSameItemSameComponents(Lnet/minecraft/world/item/ItemStack;Lnet/minecraft/world/item/ItemStack;)Z',
  'net/minecraft/world/level/ChunkPos#containing(Lnet/minecraft/core/BlockPos;)Lnet/minecraft/world/level/ChunkPos;',
  'net/minecraft/world/level/ChunkPos#contains(Lnet/minecraft/core/BlockPos;)Z',
  'net/minecraft/world/level/ChunkPos#x()I',
  'net/minecraft/world/level/ChunkPos#z()I',
  'net/minecraft/world/level/block/entity/BaseContainerBlockEntity#canPlaceItem(ILnet/minecraft/world/item/ItemStack;)Z',
  'net/minecraft/world/level/block/entity/BaseContainerBlockEntity#getBlockPos()Lnet/minecraft/core/BlockPos;',
  'net/minecraft/world/level/block/entity/BaseContainerBlockEntity#getBlockState()Lnet/minecraft/world/level/block/state/BlockState;',
  'net/minecraft/world/level/block/entity/BaseContainerBlockEntity#getItem(I)Lnet/minecraft/world/item/ItemStack;',
  'net/minecraft/world/level/block/entity/BaseContainerBlockEntity#getMaxStackSize(Lnet/minecraft/world/item/ItemStack;)I',
  'net/minecraft/world/level/block/entity/BaseContainerBlockEntity#getType()Lnet/minecraft/world/level/block/entity/BlockEntityType;',
  'net/minecraft/world/level/block/entity/BaseContainerBlockEntity#isRemoved()Z',
  'net/minecraft/world/level/block/entity/BaseContainerBlockEntity#setItem(ILnet/minecraft/world/item/ItemStack;)V',
  'net/minecraft/world/level/block/entity/BlockEntity#loadStatic(Lnet/minecraft/core/BlockPos;Lnet/minecraft/world/level/block/state/BlockState;Lnet/minecraft/nbt/CompoundTag;Lnet/minecraft/core/HolderLookup$Provider;)Lnet/minecraft/world/level/block/entity/BlockEntity;',
  'net/minecraft/world/level/chunk/LevelChunk#isUnsaved()Z',
  'net/minecraft/world/level/block/entity/BaseContainerBlockEntity#getLevel()Lnet/minecraft/world/level/Level;',
  'net/minecraft/world/level/block/entity/BaseContainerBlockEntity#setChanged()V',
  'net/minecraft/world/level/block/entity/BaseContainerBlockEntity#getAttached(Lnet/fabricmc/fabric/api/attachment/v1/AttachmentType;)Ljava/lang/Object;',
  'net/minecraft/world/level/block/entity/BaseContainerBlockEntity#setAttached(Lnet/fabricmc/fabric/api/attachment/v1/AttachmentType;Ljava/lang/Object;)Ljava/lang/Object;',
  'net/minecraft/world/level/block/entity/BaseContainerBlockEntity#saveWithFullMetadata(Lnet/minecraft/core/HolderLookup$Provider;)Lnet/minecraft/nbt/CompoundTag;',
  'net/minecraft/nbt/NbtIo#write(Lnet/minecraft/nbt/CompoundTag;Ljava/io/DataOutput;)V',
  'net/minecraft/resources/Identifier#fromNamespaceAndPath(Ljava/lang/String;Ljava/lang/String;)Lnet/minecraft/resources/Identifier;',
  'net/fabricmc/fabric/api/attachment/v1/AttachmentRegistry#createPersistent(Lnet/minecraft/resources/Identifier;Lcom/mojang/serialization/Codec;)Lnet/fabricmc/fabric/api/attachment/v1/AttachmentType;',
  'net/minecraft/world/level/block/entity/BaseContainerBlockEntity#getContainerSize()I',
  'net/minecraft/world/level/block/entity/BaseContainerBlockEntity#isLocked()Z',
  'net/minecraft/world/level/block/entity/BaseContainerBlockEntity#stillValid(Lnet/minecraft/world/entity/player/Player;)Z',
  'net/minecraft/world/level/block/entity/BlockEntity#getLevel()Lnet/minecraft/world/level/Level;',
  'net/minecraft/world/level/block/entity/BlockEntity#isRemoved()Z',
  'net/minecraft/world/level/block/state/BlockState#getBlock()Lnet/minecraft/world/level/block/Block;',
  'net/minecraft/world/level/block/state/BlockState#getValue(Lnet/minecraft/world/level/block/state/properties/Property;)Ljava/lang/Comparable;',
  'net/minecraft/world/level/block/state/properties/ChestType#SINGLELnet/minecraft/world/level/block/state/properties/ChestType;',
  'net/minecraft/world/level/border/WorldBorder#isWithinBounds(Lnet/minecraft/core/BlockPos;)Z',
  'net/minecraft/world/phys/BlockHitResult#getBlockPos()Lnet/minecraft/core/BlockPos;',
  'net/minecraft/world/phys/HitResult#getType()Lnet/minecraft/world/phys/HitResult$Type;',
  'net/minecraft/world/phys/HitResult$Type#BLOCKLnet/minecraft/world/phys/HitResult$Type;',
  'net/minecraft/world/phys/Vec3#add(Lnet/minecraft/world/phys/Vec3;)Lnet/minecraft/world/phys/Vec3;',
  'net/minecraft/world/phys/Vec3#scale(D)Lnet/minecraft/world/phys/Vec3;',
  'net/minecraft/world/phys/Vec3#xD',
  'net/minecraft/world/phys/Vec3#yD',
  'net/minecraft/world/phys/Vec3#zD',

  // Exact read-only player snapshot, detached item creation, server scheduling and targeted output.
  'net/minecraft/server/level/ServerPlayer#getMainHandItem()Lnet/minecraft/world/item/ItemStack;',
  'net/minecraft/server/level/ServerPlayer#sendSystemMessage(Lnet/minecraft/network/chat/Component;)V',
  'net/minecraft/core/registries/BuiltInRegistries#ITEMLnet/minecraft/core/DefaultedRegistry;',
  'net/minecraft/core/DefaultedRegistry#getKey(Ljava/lang/Object;)Lnet/minecraft/resources/Identifier;',
  'net/minecraft/world/item/Items#SPAWNERLnet/minecraft/world/item/Item;',
  'net/minecraft/world/item/ItemStack#is(Ljava/lang/Object;)Z',
  'net/minecraft/core/component/DataComponents#BLOCK_ENTITY_DATALnet/minecraft/core/component/DataComponentType;',
  'net/minecraft/world/item/ItemStack#has(Lnet/minecraft/core/component/DataComponentType;)Z',
  'net/minecraft/core/component/DataComponents#CONTAINERLnet/minecraft/core/component/DataComponentType;',
  'net/minecraft/core/component/DataComponents#BUNDLE_CONTENTSLnet/minecraft/core/component/DataComponentType;',
  'net/minecraft/world/item/ItemStack#get(Lnet/minecraft/core/component/DataComponentType;)Ljava/lang/Object;',
  'net/minecraft/world/item/component/ItemContainerContents#nonEmptyItems()Ljava/lang/Iterable;',
  'net/minecraft/world/item/ItemStackTemplate#create()Lnet/minecraft/world/item/ItemStack;',
  'net/minecraft/world/item/component/BundleContents#items()Ljava/util/List;',

  'com/mojang/brigadier/CommandDispatcher#register(Lcom/mojang/brigadier/builder/LiteralArgumentBuilder;)Lcom/mojang/brigadier/tree/LiteralCommandNode;',
  'com/mojang/brigadier/arguments/StringArgumentType#getString(Lcom/mojang/brigadier/context/CommandContext;Ljava/lang/String;)Ljava/lang/String;',
  'com/mojang/brigadier/arguments/StringArgumentType#greedyString()Lcom/mojang/brigadier/arguments/StringArgumentType;',
  'com/mojang/brigadier/arguments/StringArgumentType#word()Lcom/mojang/brigadier/arguments/StringArgumentType;',
  'com/mojang/brigadier/builder/LiteralArgumentBuilder#literal(Ljava/lang/String;)Lcom/mojang/brigadier/builder/LiteralArgumentBuilder;',
  'com/mojang/brigadier/builder/LiteralArgumentBuilder#executes(Lcom/mojang/brigadier/Command;)Lcom/mojang/brigadier/builder/ArgumentBuilder;',
  'com/mojang/brigadier/builder/LiteralArgumentBuilder#requires(Ljava/util/function/Predicate;)Lcom/mojang/brigadier/builder/ArgumentBuilder;',
  'com/mojang/brigadier/builder/LiteralArgumentBuilder#then(Lcom/mojang/brigadier/builder/ArgumentBuilder;)Lcom/mojang/brigadier/builder/ArgumentBuilder;',
  'com/mojang/brigadier/builder/RequiredArgumentBuilder#argument(Ljava/lang/String;Lcom/mojang/brigadier/arguments/ArgumentType;)Lcom/mojang/brigadier/builder/RequiredArgumentBuilder;',
  'com/mojang/brigadier/builder/RequiredArgumentBuilder#executes(Lcom/mojang/brigadier/Command;)Lcom/mojang/brigadier/builder/ArgumentBuilder;',
  'com/mojang/brigadier/context/CommandContext#getInput()Ljava/lang/String;',
  'com/mojang/brigadier/context/CommandContext#getSource()Ljava/lang/Object;',
  'com/mojang/authlib/GameProfile#id()Ljava/util/UUID;',
  'com/mojang/authlib/GameProfile#name()Ljava/lang/String;',
  'net/fabricmc/fabric/api/command/v2/CommandRegistrationCallback#EVENTLnet/fabricmc/fabric/api/event/Event;',
  'net/fabricmc/fabric/api/event/Event#register(Ljava/lang/Object;)V',
  'net/fabricmc/fabric/api/event/lifecycle/v1/ServerLifecycleEvents#SERVER_STARTEDLnet/fabricmc/fabric/api/event/Event;',
  'net/fabricmc/fabric/api/event/lifecycle/v1/ServerLifecycleEvents#SERVER_STOPPINGLnet/fabricmc/fabric/api/event/Event;',
  'net/fabricmc/fabric/api/entity/event/v1/ServerEntityLevelChangeEvents#AFTER_PLAYER_CHANGE_LEVELLnet/fabricmc/fabric/api/event/Event;',
  'net/fabricmc/fabric/api/entity/event/v1/ServerEntityLevelChangeEvents$AfterPlayerChange#afterChangeLevel(Lnet/minecraft/server/level/ServerPlayer;Lnet/minecraft/server/level/ServerLevel;Lnet/minecraft/server/level/ServerLevel;)V',
  'net/fabricmc/fabric/api/entity/event/v1/ServerPlayerEvents#AFTER_RESPAWNLnet/fabricmc/fabric/api/event/Event;',
  'net/fabricmc/fabric/api/entity/event/v1/ServerPlayerEvents$AfterRespawn#afterRespawn(Lnet/minecraft/server/level/ServerPlayer;Lnet/minecraft/server/level/ServerPlayer;Z)V',
  'net/fabricmc/fabric/api/entity/event/v1/ServerLivingEntityEvents#AFTER_DEATHLnet/fabricmc/fabric/api/event/Event;',
  'net/fabricmc/fabric/api/entity/event/v1/ServerLivingEntityEvents$AfterDeath#afterDeath(Lnet/minecraft/world/entity/LivingEntity;Lnet/minecraft/world/damagesource/DamageSource;)V',
  'net/fabricmc/fabric/api/event/lifecycle/v1/ServerTickEvents#END_SERVER_TICKLnet/fabricmc/fabric/api/event/Event;',
  'net/fabricmc/fabric/api/message/v1/ServerMessageEvents#CHAT_MESSAGELnet/fabricmc/fabric/api/event/Event;',
  'net/fabricmc/fabric/api/networking/v1/ServerPlayConnectionEvents#DISCONNECTLnet/fabricmc/fabric/api/event/Event;',
  'net/fabricmc/fabric/api/networking/v1/ServerPlayConnectionEvents#JOINLnet/fabricmc/fabric/api/event/Event;',
  'net/fabricmc/fabric/api/networking/v1/ServerPlayConnectionEvents$Join#onPlayReady(Lnet/minecraft/server/network/ServerGamePacketListenerImpl;Lnet/fabricmc/fabric/api/networking/v1/PacketSender;Lnet/minecraft/server/MinecraftServer;)V',
  'net/minecraft/world/entity/Entity#isAlive()Z',
  'net/minecraft/world/entity/Entity#position()Lnet/minecraft/world/phys/Vec3;',
  'net/minecraft/server/level/ServerPlayer#isAlive()Z',
  'net/minecraft/server/level/ServerPlayer#isSpectator()Z',
  'net/minecraft/server/level/ServerPlayer#position()Lnet/minecraft/world/phys/Vec3;',
  'net/minecraft/server/level/ServerPlayer#level()Lnet/minecraft/server/level/ServerLevel;',
  'net/minecraft/server/MinecraftServer#overworld()Lnet/minecraft/server/level/ServerLevel;',
  'net/minecraft/server/level/ServerLevel#isThundering()Z',
  'net/minecraft/server/level/ServerLevel#isRaining()Z',
  'net/minecraft/server/level/ServerLevel#isBrightOutside()Z',
  'net/minecraft/server/MinecraftServer#getLevel(Lnet/minecraft/resources/ResourceKey;)Lnet/minecraft/server/level/ServerLevel;',
  'net/minecraft/server/MinecraftServer#isSameThread()Z',
  'net/minecraft/core/Registry#containsKey(Lnet/minecraft/resources/Identifier;)Z',
  'net/minecraft/core/Registry#getKey(Ljava/lang/Object;)Lnet/minecraft/resources/Identifier;',
  'net/minecraft/core/Registry#getTags()Ljava/util/stream/Stream;',
  'net/minecraft/core/Registry#getValue(Lnet/minecraft/resources/Identifier;)Ljava/lang/Object;',
  'net/minecraft/core/Registry#keySet()Ljava/util/Set;',
  'net/minecraft/core/RegistryAccess$Frozen#lookupOrThrow(Lnet/minecraft/resources/ResourceKey;)Lnet/minecraft/core/Registry;',
  'net/minecraft/core/HolderSet$Named#key()Lnet/minecraft/tags/TagKey;',
  'net/minecraft/core/HolderSet$Named#stream()Ljava/util/stream/Stream;',
  'net/minecraft/core/component/DataComponentPatch#isEmpty()Z',
  'net/minecraft/core/registries/BuiltInRegistries#RECIPE_TYPELnet/minecraft/core/Registry;',
  'net/minecraft/core/registries/Registries#ITEMLnet/minecraft/resources/ResourceKey;',
  'net/minecraft/server/MinecraftServer#getRecipeManager()Lnet/minecraft/world/item/crafting/RecipeManager;',
  'net/minecraft/server/MinecraftServer#registryAccess()Lnet/minecraft/core/RegistryAccess$Frozen;',
  'net/minecraft/tags/TagKey#location()Lnet/minecraft/resources/Identifier;',
  'net/minecraft/world/item/ItemStack#<init>(Lnet/minecraft/world/level/ItemLike;)V',
  'net/minecraft/world/item/ItemStack#EMPTYLnet/minecraft/world/item/ItemStack;',
  'net/minecraft/world/item/ItemStack#getComponentsPatch()Lnet/minecraft/core/component/DataComponentPatch;',
  'net/minecraft/world/item/ItemStack#getCount()I',
  'net/minecraft/world/item/ItemStack#getItem()Lnet/minecraft/world/item/Item;',
  'net/minecraft/world/item/ItemStack#isEmpty()Z',
  'net/minecraft/world/item/crafting/CraftingInput#of(IILjava/util/List;)Lnet/minecraft/world/item/crafting/CraftingInput;',
  'net/minecraft/world/item/crafting/CraftingInput#items()Ljava/util/List;',
  'net/minecraft/world/item/crafting/CraftingRecipe#assemble(Lnet/minecraft/world/item/crafting/RecipeInput;)Lnet/minecraft/world/item/ItemStack;',
  'net/minecraft/world/item/crafting/CraftingRecipe#getRemainingItems(Lnet/minecraft/world/item/crafting/CraftingInput;)Lnet/minecraft/core/NonNullList;',
  'net/minecraft/world/item/crafting/Ingredient#items()Ljava/util/stream/Stream;',
  'net/minecraft/world/item/crafting/PlacementInfo#ingredients()Ljava/util/List;',
  'net/minecraft/world/item/crafting/Recipe#getClass()Ljava/lang/Class;',
  'net/minecraft/world/item/crafting/Recipe#getType()Lnet/minecraft/world/item/crafting/RecipeType;',
  'net/minecraft/world/item/crafting/Recipe#isSpecial()Z',
  'net/minecraft/world/item/crafting/RecipeHolder#id()Lnet/minecraft/resources/ResourceKey;',
  'net/minecraft/world/item/crafting/RecipeHolder#value()Lnet/minecraft/world/item/crafting/Recipe;',
  'net/minecraft/world/item/crafting/RecipeManager#getRecipes()Ljava/util/Collection;',
  'net/minecraft/world/item/crafting/ShapedRecipe#getHeight()I',
  'net/minecraft/world/item/crafting/ShapedRecipe#getIngredients()Ljava/util/List;',
  'net/minecraft/world/item/crafting/ShapedRecipe#getWidth()I',
  'net/minecraft/world/item/crafting/ShapelessRecipe#placementInfo()Lnet/minecraft/world/item/crafting/PlacementInfo;',
  'net/minecraft/world/item/crafting/SingleItemRecipe#assemble(Lnet/minecraft/world/item/crafting/SingleRecipeInput;)Lnet/minecraft/world/item/ItemStack;',
  'net/minecraft/world/item/crafting/SingleItemRecipe#input()Lnet/minecraft/world/item/crafting/Ingredient;',
  'net/minecraft/world/item/crafting/SingleRecipeInput#<init>(Lnet/minecraft/world/item/ItemStack;)V',
  'net/minecraft/server/level/ServerLevel#getChunkSource()Lnet/minecraft/server/level/ServerChunkCache;',
  'net/minecraft/server/level/ServerLevel#getWorldBorder()Lnet/minecraft/world/level/border/WorldBorder;',
  'net/minecraft/server/level/ServerLevel#isPositionEntityTicking(Lnet/minecraft/core/BlockPos;)Z',
  'net/minecraft/server/level/ServerChunkCache#hasChunk(II)Z',
  'net/minecraft/server/level/ServerChunkCache#isPositionTicking(J)Z',
  'net/minecraft/world/level/chunk/ChunkSource#hasChunk(II)Z',
  'net/minecraft/core/BlockPos#containing(DDD)Lnet/minecraft/core/BlockPos;',
  'net/minecraft/core/BlockPos#getX()I',
  'net/minecraft/core/BlockPos#getY()I',
  'net/minecraft/core/BlockPos#getZ()I',
  'net/minecraft/world/phys/Vec3#x()D',
  'net/minecraft/world/phys/Vec3#y()D',
  'net/minecraft/world/phys/Vec3#z()D',
  'net/minecraft/core/Vec3i#getX()I',
  'net/minecraft/core/Vec3i#getZ()I',
  'net/minecraft/core/Position#x()D',
  'net/minecraft/core/Position#y()D',
  'net/minecraft/core/Position#z()D',
  'net/minecraft/world/level/ChunkPos#pack(II)J',
  'net/minecraft/world/level/Level#getWorldBorder()Lnet/minecraft/world/level/border/WorldBorder;',
  'net/minecraft/world/level/border/WorldBorder#getMinX()D',
  'net/minecraft/world/level/border/WorldBorder#getMaxX()D',
  'net/minecraft/world/level/border/WorldBorder#getMinZ()D',
  'net/minecraft/world/level/border/WorldBorder#getMaxZ()D',
  'net/minecraft/world/entity/Entity#getBlockX()I',
  'net/minecraft/world/entity/Entity#getBlockY()I',
  'net/minecraft/world/entity/Entity#getBlockZ()I',
  'net/minecraft/server/level/ServerPlayer#getBlockX()I',
  'net/minecraft/server/level/ServerPlayer#getBlockY()I',
  'net/minecraft/server/level/ServerPlayer#getBlockZ()I',
  'net/minecraft/server/level/ServerLevel#dimension()Lnet/minecraft/resources/ResourceKey;',
  'net/minecraft/server/level/ServerLevel#getServer()Lnet/minecraft/server/MinecraftServer;',
  'net/fabricmc/loader/api/FabricLoader#getConfigDir()Ljava/nio/file/Path;',
  'net/fabricmc/loader/api/FabricLoader#getInstance()Lnet/fabricmc/loader/api/FabricLoader;',
  'net/fabricmc/loader/api/FabricLoader#getModContainer(Ljava/lang/String;)Ljava/util/Optional;',
  'net/fabricmc/loader/api/ModContainer#getMetadata()Lnet/fabricmc/loader/api/metadata/ModMetadata;',
  'net/fabricmc/loader/api/Version#getFriendlyString()Ljava/lang/String;',
  'net/fabricmc/loader/api/metadata/ModMetadata#getVersion()Lnet/fabricmc/loader/api/Version;',
  'net/minecraft/commands/Commands#argument(Ljava/lang/String;Lcom/mojang/brigadier/arguments/ArgumentType;)Lcom/mojang/brigadier/builder/RequiredArgumentBuilder;',
  'net/minecraft/commands/Commands#literal(Ljava/lang/String;)Lcom/mojang/brigadier/builder/LiteralArgumentBuilder;',
  'net/minecraft/commands/CommandSourceStack#getPlayer()Lnet/minecraft/server/level/ServerPlayer;',
  'net/minecraft/commands/CommandSourceStack#getEntity()Lnet/minecraft/world/entity/Entity;',
  'net/minecraft/commands/CommandSourceStack#getLevel()Lnet/minecraft/server/level/ServerLevel;',
  'net/minecraft/commands/CommandSourceStack#sendFailure(Lnet/minecraft/network/chat/Component;)V',
  'net/minecraft/server/level/ServerPlayer#connectionLnet/minecraft/server/network/ServerGamePacketListenerImpl;',
  'net/minecraft/server/network/ServerGamePacketListenerImpl#playerLnet/minecraft/server/level/ServerPlayer;',
  'net/minecraft/server/network/ServerGamePacketListenerImpl#isAcceptingMessages()Z',
  'net/minecraft/server/network/ServerGamePacketListenerImpl#onDisconnect(Lnet/minecraft/network/DisconnectionDetails;)V',
  'net/minecraft/server/level/ServerPlayer#getUUID()Ljava/util/UUID;',
  'net/minecraft/server/level/ServerPlayer#createCommandSourceStack()Lnet/minecraft/commands/CommandSourceStack;',
  'net/minecraft/server/level/ServerPlayer#commandSource()Lnet/minecraft/commands/CommandSource;',
  'net/minecraft/server/level/ServerPlayer#getGameProfile()Lcom/mojang/authlib/GameProfile;',
  'net/minecraft/server/level/ServerPlayer#sendSystemMessage(Lnet/minecraft/network/chat/Component;Z)V',
  'net/minecraft/core/Holder#unwrapKey()Ljava/util/Optional;',
  'net/minecraft/resources/ResourceKey#identifier()Lnet/minecraft/resources/Identifier;',
  'net/minecraft/server/players/PlayerList#getPlayer(Ljava/util/UUID;)Lnet/minecraft/server/level/ServerPlayer;',
  'net/minecraft/server/players/PlayerList#getPlayers()Ljava/util/List;',
  'net/minecraft/server/MinecraftServer#getPlayerList()Lnet/minecraft/server/players/PlayerList;',
  'net/minecraft/server/MinecraftServer#usesAuthentication()Z',
  'net/minecraft/commands/CommandSourceStack#getServer()Lnet/minecraft/server/MinecraftServer;',
  'net/minecraft/network/chat/FilterMask#isEmpty()Z',
  'net/minecraft/network/chat/ChatType#CHATLnet/minecraft/resources/ResourceKey;',
  'net/minecraft/network/chat/ChatType$Bound#chatType()Lnet/minecraft/core/Holder;',
  'net/minecraft/network/chat/PlayerChatMessage#filterMask()Lnet/minecraft/network/chat/FilterMask;',
  'net/minecraft/network/chat/PlayerChatMessage#sender()Ljava/util/UUID;',
  'net/minecraft/network/chat/PlayerChatMessage#signedContent()Ljava/lang/String;',
  'net/minecraft/network/chat/PlayerChatMessage#hasSignature()Z',
  'net/minecraft/core/Holder#is(Lnet/minecraft/resources/ResourceKey;)Z',
  'net/minecraft/network/chat/Component#literal(Ljava/lang/String;)Lnet/minecraft/network/chat/MutableComponent;',
  'net/minecraft/resources/Identifier#toString()Ljava/lang/String;',
  'net/minecraft/world/level/Level#dimension()Lnet/minecraft/resources/ResourceKey;',
]);
const crcTable = makeCrcTable();

export function verifyJar(jarPath) {
  const startedAt = performance.now();
  const stat = statSync(jarPath);
  if (!stat.isFile() || stat.size < 22 || stat.size > MAX_JAR_BYTES) {
    reject('archive-size-limit', `bytes=${stat.size}; allowed=22..${MAX_JAR_BYTES}`);
  }
  const bytes = readFileSync(jarPath);
  if (bytes.length !== stat.size || bytes.length > MAX_JAR_BYTES) reject('archive-size-limit', `bytes=${bytes.length}; allowed=22..${MAX_JAR_BYTES}`);
  checkDeadline(startedAt);
  const entries = readZipEntries(bytes, startedAt);
  const required = [
    'fabric.mod.json', 'worldspeaker-deployment.json', 'worldspeaker-deployment.properties',
    'worldspeaker-deployment.sha256', SERVER_OUTPUT_MIXIN_CONFIG,
    PRIVATE_FILE_READER_RESOURCE,
  ];
  for (const name of required) if (!entries.has(name)) reject('required-entry-missing', `entry=${name}`);
  const reader = entries.get(PRIVATE_FILE_READER_RESOURCE);
  if (reader.length < 1 || reader.length > 16_384 ||
      createHash('sha256').update(reader).digest('hex') !== PRIVATE_FILE_READER_SHA256) {
    reject('private-reader-resource-invalid', `entry=${PRIVATE_FILE_READER_RESOURCE}`);
  }

  inspectPaths(entries);
  inspectMetadata(entries);

  const classes = [...entries.entries()].filter(([name]) => name.endsWith('.class'));
  if (classes.length === 0 || classes.length > MAX_CLASS_COUNT) {
    reject('class-count-limit', `classes=${classes.length}; allowed=1..${MAX_CLASS_COUNT}`);
  }
  const sourceMixinEntries = classes.map(([name]) => name).filter((name) => name.startsWith('org/worldspeaker/mixin/'));
  if (stableJson(sourceMixinEntries.sort()) !== stableJson(REVIEWED_MIXIN_ENTRIES)) {
    reject('mixin-class-boundary-invalid', `entries=${sourceMixinEntries.join(',') || 'none'}; expected=${REVIEWED_MIXIN_ENTRIES.join(',')}`);
  }

  const refs = { classReferences: [], members: [] };
  for (const [name, classBytes] of classes) {
    checkDeadline(startedAt);
    if (classBytes.length > MAX_CLASS_BYTES) reject('class-size-limit', `entry=${name}; bytes=${classBytes.length}`);
    if (name.startsWith('net/minecraft/client/') || name.startsWith('net/fabricmc/fabric/api/client/') || name.startsWith('org/worldspeaker/client/')) {
      reject('client-class', `entry=${name}`);
    }
    const parsed = parseClassFile(classBytes, name);
    if (name === 'org/worldspeaker/mixin/ServerPlayNetworkHandlerInvocationMixin.class') {
      inspectCommandCaptureHandlers(parsed, name);
    }
    if (name === SERVER_OUTPUT_MIXIN_ENTRY) inspectServerOutputAccessorClass(parsed, name);
    else if (REVIEWED_MIXIN_ENTRIES.includes(name) && !parsed.constants.includes('Lorg/spongepowered/asm/mixin/Mixin;')) {
      reject('mixin-class-annotation-missing', `entry=${name}; expected @Mixin`);
    }
    if (REVIEWED_MIXIN_ENTRIES.includes(name)) inspectNativeMixinAnnotations(parsed, name);
    for (const className of parsed.classes) refs.classReferences.push({ name: className, entry: name });
    for (const constant of parsed.constants) {
      if (constant.startsWith('Lorg/spongepowered/asm/mixin/')) {
        const mixinClass = constant.slice(1).split(/[;<]/u, 1)[0];
        refs.classReferences.push({ name: mixinClass, entry: name });
      }
    }
    refs.members.push(...parsed.members.map((member) => ({ ...member, entry: name })));
  }
  inspectApiReferences(refs);

  const sha256 = createHash('sha256').update(bytes).digest('hex');
  return { bytes: bytes.length, sha256, entries: entries.size, classes: classes.length };
}

export function readZipEntries(archive, startedAt = performance.now()) {
  if (!Buffer.isBuffer(archive) || archive.length < 22 || archive.length > MAX_JAR_BYTES) {
    reject('archive-size-limit', `bytes=${archive?.length ?? 'invalid'}; allowed=22..${MAX_JAR_BYTES}`);
  }
  const endRecord = findEndRecord(archive);
  if (endRecord.diskNumber !== 0 || endRecord.centralDisk !== 0 || endRecord.diskEntries !== endRecord.entryCount) {
    reject('multi-disk-zip', 'multi-disk and ZIP64 archives are not supported');
  }
  if (endRecord.entryCount > MAX_ENTRIES || endRecord.entryCount === 0xffff || endRecord.centralSize === 0xffffffff || endRecord.centralOffset === 0xffffffff) {
    reject('entry-count-limit', `entries=${endRecord.entryCount}; allowed=0..${MAX_ENTRIES}`);
  }
  if (endRecord.centralOffset + endRecord.centralSize !== endRecord.offset) {
    reject('invalid-central-directory', 'central directory bounds do not match end record');
  }

  const entries = new Map();
  const localRanges = [];
  let totalUncompressed = 0;
  let cursor = endRecord.centralOffset;
  for (let index = 0; index < endRecord.entryCount; index += 1) {
    checkDeadline(startedAt);
    requireRange(archive, cursor, 46, 'central-directory-truncated');
    if (archive.readUInt32LE(cursor) !== 0x02014b50) reject('invalid-central-directory', `record=${index}`);
    const flags = archive.readUInt16LE(cursor + 8);
    const method = archive.readUInt16LE(cursor + 10);
    const crc = archive.readUInt32LE(cursor + 16);
    const compressedSize = archive.readUInt32LE(cursor + 20);
    const uncompressedSize = archive.readUInt32LE(cursor + 24);
    const nameLength = archive.readUInt16LE(cursor + 28);
    const extraLength = archive.readUInt16LE(cursor + 30);
    const commentLength = archive.readUInt16LE(cursor + 32);
    const diskStart = archive.readUInt16LE(cursor + 34);
    const externalAttributes = archive.readUInt32LE(cursor + 38);
    const localOffset = archive.readUInt32LE(cursor + 42);
    const recordLength = 46 + nameLength + extraLength + commentLength;
    requireRange(archive, cursor, recordLength, 'central-directory-truncated');
    if (diskStart !== 0 || compressedSize === 0xffffffff || uncompressedSize === 0xffffffff || localOffset === 0xffffffff) {
      reject('zip64-or-multi-disk-entry', `record=${index}`);
    }
    if (flags & 1) reject('encrypted-entry', `record=${index}`);
    if (method !== 0 && method !== 8) reject('unsupported-compression', `record=${index}; method=${method}`);
    if (compressedSize > MAX_ENTRY_BYTES || uncompressedSize > MAX_ENTRY_BYTES) {
      reject('entry-size-limit', `record=${index}; compressed=${compressedSize}; uncompressed=${uncompressedSize}`);
    }
    totalUncompressed += uncompressedSize;
    if (totalUncompressed > MAX_TOTAL_UNCOMPRESSED_BYTES) reject('expanded-size-limit', `expanded=${totalUncompressed}`);

    const rawName = archive.subarray(cursor + 46, cursor + 46 + nameLength);
    const name = decodeEntryName(rawName, flags, index);
    validateEntryName(name);
    if (entries.has(name)) reject('duplicate-entry', `entry=${name}`);
    const extra = archive.subarray(cursor + 46 + nameLength, cursor + 46 + nameLength + extraLength);
    rejectZip64Extra(extra, name);
    const unixMode = externalAttributes >>> 16;
    if ((unixMode & 0xf000) === 0xa000) reject('symbolic-link-entry', `entry=${name}`);

    const local = readLocalEntry(archive, localOffset, name, flags, method, compressedSize, uncompressedSize, crc, endRecord.centralOffset);
    const entryRangeEnd = local.dataOffset + compressedSize + local.descriptorLength;
    localRanges.push([localOffset, entryRangeEnd, name]);
    const compressed = archive.subarray(local.dataOffset, local.dataOffset + compressedSize);
    let content;
    try {
      content = method === 0 ? Buffer.from(compressed) : inflateRawSync(compressed, { maxOutputLength: uncompressedSize + 1 });
    } catch (error) {
      reject('invalid-compressed-entry', `entry=${name}; reason=${safeReason(error)}`);
    }
    if (content.length !== uncompressedSize) reject('entry-size-mismatch', `entry=${name}; observed=${content.length}; declared=${uncompressedSize}`);
    if (crc32(content) !== crc) reject('entry-crc-mismatch', `entry=${name}`);
    if (!name.endsWith('/') && content.length > 0) entries.set(name, content);
    else entries.set(name, Buffer.alloc(0));
    cursor += recordLength;
  }
  if (cursor !== endRecord.offset) reject('invalid-central-directory', `end=${cursor}; expected=${endRecord.offset}`);
  localRanges.sort((left, right) => left[0] - right[0]);
  for (let i = 1; i < localRanges.length; i += 1) {
    if (localRanges[i][0] < localRanges[i - 1][1]) reject('overlapping-local-entries', `entry=${localRanges[i][2]}`);
  }
  checkDeadline(startedAt);
  return entries;
}

export function parseClassFile(bytes, entryName = '<class>') {
  const reader = new ClassReader(bytes, entryName);
  const magic = reader.u4();
  if (magic !== 0xcafebabe) reject('malformed-class', `entry=${entryName}; bad magic`);
  const minor = reader.u2();
  const major = reader.u2();
  if (major < 45 || major > 69 || minor === 0xffff) reject('malformed-class', `entry=${entryName}; unsupported class version=${major}.${minor}`);
  const cpCount = reader.u2();
  if (cpCount < 1 || cpCount > MAX_CONSTANT_POOL_COUNT) reject('constant-pool-limit', `entry=${entryName}; count=${cpCount}`);
  const cp = new Array(cpCount);
  for (let index = 1; index < cpCount; index += 1) {
    const tag = reader.u1();
    switch (tag) {
      case 1: {
        const length = reader.u2();
        cp[index] = { tag, value: decodeModifiedUtf8(reader.bytes(length), entryName, index) };
        break;
      }
      case 3:
        cp[index] = { tag, value: reader.u4() | 0 };
        break;
      case 4:
        reader.skip(4);
        cp[index] = { tag };
        break;
      case 5:
      case 6:
        if (index + 1 >= cpCount) reject('malformed-class', `entry=${entryName}; wide constant has no reserved slot`);
        reader.skip(8);
        cp[index] = { tag };
        index += 1;
        break;
      case 7:
      case 8:
      case 16:
      case 19:
      case 20:
        cp[index] = { tag, index: reader.u2() };
        break;
      case 9:
      case 10:
      case 11:
      case 12:
      case 17:
      case 18:
        cp[index] = { tag, first: reader.u2(), second: reader.u2() };
        break;
      case 15:
        cp[index] = { tag, kind: reader.u1(), index: reader.u2() };
        break;
      default:
        reject('malformed-class', `entry=${entryName}; unknown constant-pool tag=${tag}`);
    }
  }

  const utf8 = (index) => {
    const value = cp[index];
    if (!value || value.tag !== 1) reject('malformed-class', `entry=${entryName}; bad UTF8 index=${index}`);
    return value.value;
  };
  const className = (index) => {
    const value = cp[index];
    if (!value || value.tag !== 7) reject('malformed-class', `entry=${entryName}; bad class index=${index}`);
    return utf8(value.index);
  };
  const nameAndType = (index) => {
    const value = cp[index];
    if (!value || value.tag !== 12) reject('malformed-class', `entry=${entryName}; bad name/type index=${index}`);
    return { name: utf8(value.first), descriptor: utf8(value.second) };
  };

  const classes = new Set();
  const members = [];
  for (let index = 1; index < cpCount; index += 1) {
    const value = cp[index];
    if (!value) continue;
    if (value.tag === 7) {
      const referencedClass = className(index);
      if (referencedClass.startsWith('[')) addDescriptorClasses(referencedClass, classes);
      else classes.add(referencedClass);
    }
    if (value.tag === 9 || value.tag === 10 || value.tag === 11) {
      const owner = className(value.first);
      const { name, descriptor } = nameAndType(value.second);
      addDescriptorClasses(descriptor, classes);
      members.push({ owner, name, descriptor, kind: value.tag === 9 ? 'field' : 'method' });
    } else if (value.tag === 16) {
      addDescriptorClasses(utf8(value.index), classes);
    } else if (value.tag === 12) {
      addDescriptorClasses(utf8(value.second), classes);
    }
  }

  validateConstantPool(cp, utf8, className, nameAndType, entryName);
  const classAccess = reader.u2();
  const thisClass = className(reader.u2());
  const superClass = reader.u2();
  if (superClass !== 0) className(superClass);
  const interfaceCount = reader.u2();
  if (interfaceCount > cpCount) reject('malformed-class', `entry=${entryName}; interface count=${interfaceCount}`);
  for (let i = 0; i < interfaceCount; i += 1) className(reader.u2());
  const fields = skipMembers(reader, cp, utf8, entryName, classes);
  const methods = skipMembers(reader, cp, utf8, entryName, classes);
  const annotations = skipAttributes(reader, cp, utf8, entryName);
  if (reader.offset !== bytes.length) reject('malformed-class', `entry=${entryName}; trailing class bytes=${bytes.length - reader.offset}`);
  return {
    classes,
    members,
    constants: cp.filter((value) => value?.tag === 1).map((value) => value.value),
    fields,
    methods,
    classAccess,
    thisClass,
    annotations,
  };
}

export function decodeModifiedUtf8(bytes, entryName = '<class>', constantIndex = 0) {
  const context = `entry=${entryName}; CONSTANT_Utf8 index=${constantIndex}`;
  if (!Buffer.isBuffer(bytes) || bytes.length > MAX_CONSTANT_UTF8_BYTES) {
    reject('malformed-class', `${context}; modified UTF-8 length must be 0..${MAX_CONSTANT_UTF8_BYTES}`);
  }

  const units = new Uint16Array(bytes.length);
  let unitCount = 0;
  const fail = (reason, offset) => reject('malformed-class', `${context}; modified UTF-8 ${reason} at byte=${offset}`);
  const continuation = (offset, sequenceStart) => {
    if (offset >= bytes.length) fail('truncated sequence', sequenceStart);
    if ((bytes[offset] & 0xc0) !== 0x80) fail('bad continuation', offset);
    return bytes[offset];
  };

  for (let offset = 0; offset < bytes.length;) {
    const first = bytes[offset];
    if (first === 0) fail('forbidden raw NUL', offset);
    if (first <= 0x7f) {
      units[unitCount++] = first;
      offset += 1;
      continue;
    }

    if (first === 0xc0 || first === 0xc1) {
      const second = continuation(offset + 1, offset);
      if (first === 0xc0 && second === 0x80) units[unitCount++] = 0;
      else fail('disallowed overlong sequence', offset);
      offset += 2;
      continue;
    }

    if (first >= 0xc2 && first <= 0xdf) {
      const second = continuation(offset + 1, offset);
      units[unitCount++] = ((first & 0x1f) << 6) | (second & 0x3f);
      offset += 2;
      continue;
    }

    if (first >= 0xe0 && first <= 0xef) {
      const second = continuation(offset + 1, offset);
      if (first === 0xe0 && second < 0xa0) fail('disallowed overlong sequence', offset);
      const third = continuation(offset + 2, offset);
      // Modified UTF-8 encodes UTF-16 code units, so surrogate code units are
      // valid here and an astral character arrives as a three-byte pair.
      units[unitCount++] = ((first & 0x0f) << 12) | ((second & 0x3f) << 6) | (third & 0x3f);
      offset += 3;
      continue;
    }

    if (first >= 0xf0 && first <= 0xf7) fail('forbidden four-byte sequence', offset);
    fail(`invalid lead byte=0x${first.toString(16).padStart(2, '0')}`, offset);
  }

  const chunks = [];
  for (let start = 0; start < unitCount; start += 4096) {
    chunks.push(String.fromCharCode(...units.subarray(start, Math.min(start + 4096, unitCount))));
  }
  return chunks.join('');
}

function inspectPaths(entries) {
  for (const name of entries.keys()) {
    const lower = name.toLowerCase();
    if (lower.startsWith('assets/') || lower.startsWith('data/')) reject('custom-content-entry', `entry=${name}`);
    if (lower.endsWith('.jar')) reject('nested-jar', `entry=${name}`);
    if (lower.endsWith('.accesswidener')) reject('mixin-or-access-widener', `entry=${name}`);
    if (lower.endsWith('refmap.json')) reject('metadata-mixin-boundary-invalid', `entry=${name}; native official names require no refmap`);
    if (lower.endsWith('.mixins.json') && name !== SERVER_OUTPUT_MIXIN_CONFIG) {
      reject('mixin-or-access-widener', `entry=${name}`);
    }
    if (lower === 'pack.mcmeta' || lower.endsWith('/pack.mcmeta') || lower === 'pack.png' || lower.endsWith('/pack.png')) {
      reject('resource-pack-metadata', `entry=${name}`);
    }
  }
}

function inspectMetadata(entries) {
  const fabric = parseJson(entries.get('fabric.mod.json'), 'fabric.mod.json');
  const mixinConfig = parseJson(entries.get(SERVER_OUTPUT_MIXIN_CONFIG), SERVER_OUTPUT_MIXIN_CONFIG);
  const embeddedBytes = entries.get('worldspeaker-deployment.json');
  const embedded = parseJson(embeddedBytes, 'worldspeaker-deployment.json');
  const canonicalBytes = readFileSync(resolve(REPOSITORY_ROOT, 'compatibility/deployment.json'));
  const canonical = parseJson(canonicalBytes, 'compatibility/deployment.json');
  const props = parseProperties(entries.get('worldspeaker-deployment.properties'), 'worldspeaker-deployment.properties');
  const expectedHash = entries.get('worldspeaker-deployment.sha256').toString('utf8').trim();
  const canonicalHash = createHash('sha256').update(canonicalBytes).digest('hex');
  if (!/^[a-f0-9]{64}$/.test(expectedHash) || expectedHash !== canonicalHash) {
    reject('embedded-contract-hash-mismatch', `entry=worldspeaker-deployment.sha256; observed=${expectedHash}; expected=${canonicalHash}`);
  }
  if (stableJson(embedded) !== stableJson(canonical)) {
    reject('embedded-contract-drift', 'entry=worldspeaker-deployment.json; content differs from canonical deployment contract');
  }
  if (fabric.id !== 'worldspeaker') reject('metadata-drift', `entry=fabric.mod.json; field=id; observed=${String(fabric.id)}`);
  if (fabric.environment !== 'server') reject('metadata-client-environment', `entry=fabric.mod.json; field=environment; observed=${String(fabric.environment)}`);
  if (!exactObjectKeys(fabric.entrypoints, ['main']) || !Array.isArray(fabric.entrypoints.main) ||
      fabric.entrypoints.main.length !== 1 || fabric.entrypoints.main[0] !== MAIN_ENTRYPOINT) {
    reject('metadata-entrypoint-drift', `entry=fabric.mod.json; field=entrypoints; expected=main:${MAIN_ENTRYPOINT}`);
  }
  if (stableJson(fabric.mixins) !== stableJson([SERVER_OUTPUT_MIXIN_CONFIG]) ||
       stableJson(mixinConfig) !== stableJson({
        required: true,
        minVersion: '0.8.5',
        package: 'org.worldspeaker.mixin',
        compatibilityLevel: 'JAVA_25',
          mixins: REVIEWED_MIXIN_NAMES,
       }) ||
       Object.hasOwn(fabric, 'accessWidener') || Object.hasOwn(fabric, 'access_widener')) {
    reject('metadata-mixin-boundary-invalid',
      `entry=fabric.mod.json; expected only server accessor config=${SERVER_OUTPUT_MIXIN_CONFIG}`);
  }
  if (!embedded.target || embedded.target.serverOnly !== true || embedded.target.selection !== 'selected' ||
      embedded.mod?.id !== 'worldspeaker' || embedded.qualification?.state !== 'unqualified') {
    reject('embedded-server-only-contract-invalid', 'entry=worldspeaker-deployment.json; expected selected server-only unqualified Worldspeaker contract');
  }
  if (fabric.depends?.minecraft !== embedded.target.minecraft ||
      fabric.depends?.fabricloader !== embedded.runtimeDependencies?.fabricLoader ||
      fabric.depends?.['fabric-api'] !== embedded.runtimeDependencies?.fabricApi ||
      embedded.target.minecraft !== '26.3' || embedded.target.java?.major !== 25 ||
      fabric.depends?.java !== '>=25') {
    reject('metadata-dependency-drift', 'entry=fabric.mod.json; dependencies disagree with embedded deployment contract');
  }
  if (props.deploymentId !== embedded.deploymentId || props.manifestRevision !== embedded.manifestRevision ||
      props.manifestSha256 !== expectedHash || props.minecraftVersion !== embedded.target.minecraft ||
      props.fabricLoaderVersion !== embedded.runtimeDependencies.fabricLoader ||
      props.fabricApiVersion !== embedded.runtimeDependencies.fabricApi ||
      props.javaMajor !== String(embedded.target.java.major)) {
    reject('embedded-properties-drift', 'entry=worldspeaker-deployment.properties; values disagree with embedded JSON contract');
  }
}

function inspectApiReferences(refs) {
  for (const ref of refs.members) {
    if (!isGameApi(ref.owner)) continue;
    if (isOfferingEntry(ref.entry) && (/^(?:getMainHandItem|getOffhandItem|getInventory|getEnderChestInventory|getCarried|containerMenu|inventoryMenu|canOpen|unpackLootTable|removeItem|removeItemNoUpdate|setItem|setCount|shrink|grow|clearContent|startOpen|stopOpen|openMenu|setChanged|setBlock)$/.test(ref.name) || /\/Inventory$|PlayerEnderChestContainer$/.test(ref.owner))) {
      reject('offering-inventory-or-mutation-reference', `entry=${ref.entry}; reference=${ref.owner}#${ref.name}${ref.descriptor}`);
    }
    const forbidden = classifyForbidden(ref.owner, ref.name);
    const symbol = `${ref.owner}#${ref.name}${ref.descriptor}`;
    if (forbidden) reject(forbidden, `entry=${ref.entry}; reference=${symbol}`);
    if (!isAllowedMember(ref)) reject('unknown-game-api-reference', `entry=${ref.entry}; reference=${symbol}`);
  }
  for (const { name, entry } of refs.classReferences) {
    if (name.startsWith('org/spongepowered/asm/mixin/')) {
      const accessorOnly = name === 'org/spongepowered/asm/mixin/gen/Accessor';
      const commandCaptureOnly = name === 'org/spongepowered/asm/mixin/injection/ModifyArgs' ||
        name === 'org/spongepowered/asm/mixin/injection/invoke/arg/Args';
      if (!REVIEWED_MIXIN_ENTRIES.includes(entry) || !ALLOWED_MIXIN_API_CLASSES.has(name) ||
          accessorOnly && entry !== SERVER_OUTPUT_MIXIN_ENTRY ||
          commandCaptureOnly && entry !== 'org/worldspeaker/mixin/ServerPlayNetworkHandlerInvocationMixin.class') {
        reject('mixin-api-reference', `entry=${entry}; reference=${name}`);
      }
      continue;
    }
    if (isClientApi(name)) reject('client-api-reference', `reference=${name}`);
    const forbidden = classifyForbiddenClass(name);
    if (forbidden) reject(forbidden, `reference=${name}`);
    if (isGameApi(name) && !isAllowedClass(name)) reject('unknown-game-api-reference', `reference=${name}`);
  }
}

function inspectCommandCaptureHandlers(parsed, entry) {
  const handlers = [
    ['worldspeaker$bindUnsignedCommandReceipt', 'ServerboundChatCommandPacket'],
    ['worldspeaker$bindSignedCommandReceipt', 'ServerboundChatCommandSignedPacket'],
  ];
  for (const [name, packet] of handlers) {
    const methods = parsed.methods.filter((method) => method.name === name);
    const descriptor = '(Lorg/spongepowered/asm/mixin/injection/invoke/arg/Args;' +
      `Lnet/minecraft/network/protocol/game/${packet};)V`;
    if (methods.length !== 1 || methods[0].access !== 0x0002 ||
        methods[0].descriptor !== descriptor ||
        !parsed.constants.includes('Lorg/spongepowered/asm/mixin/injection/ModifyArgs;') ||
        parsed.constants.includes('Lorg/spongepowered/asm/mixin/injection/ModifyArg;')) {
      reject('command-capture-mixin-bytecode-invalid', `entry=${entry}; handler=${name}; expected enclosing packet capture with @ModifyArgs`);
    }
  }
}

function inspectServerOutputAccessorClass(parsed, entry) {
  const annotationTypes = parsed.constants.filter((value) => value.startsWith('Lorg/spongepowered/asm/mixin/'))
    .sort();
  const expectedAnnotationTypes = [
    'Lorg/spongepowered/asm/mixin/Mixin;',
    'Lorg/spongepowered/asm/mixin/gen/Accessor;',
  ].sort();
  const expectedMethod = parsed.methods.length === 1 && parsed.methods[0].access === 0x0401 &&
    parsed.methods[0].name === 'worldspeaker$getCommandOutput' &&
    parsed.methods[0].descriptor === '()Lnet/minecraft/commands/CommandSource;';
  const expectedClassReferences = new Set([
    'java/lang/Object',
    'net/minecraft/commands/CommandSource',
    'net/minecraft/commands/CommandSourceStack',
  ]);
  const annotationClassReferences = new Set();
  for (const constant of parsed.constants) addDescriptorClasses(constant, annotationClassReferences);
  const actualGameReferences = [...new Set([...parsed.classes, ...annotationClassReferences])]
    .filter((name) => name.startsWith('net/minecraft/'));
  if (parsed.thisClass !== SERVER_OUTPUT_MIXIN_CLASS || (parsed.classAccess & 0x0200) === 0 ||
      parsed.fields.length !== 0 || !expectedMethod || !parsed.constants.includes('source') ||
      stableJson(annotationTypes) !== stableJson(expectedAnnotationTypes) ||
      actualGameReferences.some((name) => !expectedClassReferences.has(name)) ||
      [...expectedClassReferences].some((name) => name.startsWith('net/minecraft/') && !actualGameReferences.includes(name))) {
    reject('mixin-accessor-bytecode-invalid', `entry=${entry}; expected only CommandSourceStack.source accessor`);
  }
}

// Native names have no remap table to pin. Inspect the actual annotations instead:
// adding another target, injection, cancellation flag, slice or redirect fails closed.
function inspectNativeMixinAnnotations(parsed, entry) {
  const annotation = (name, values) => ({ type: `Lorg/spongepowered/asm/mixin/${name};`, values });
  const inject = (method, at, extra = {}) => annotation('injection/Inject', {
    method: [method], at: [annotation('injection/At', { value: at })], ...extra,
  });
  const bind = (method) => annotation('injection/ModifyArgs', {
    method: [method],
    at: [annotation('injection/At', {
      value: 'INVOKE',
      target: 'Lnet/minecraft/server/network/ServerGamePacketListenerImpl;tryHandleChat(Ljava/lang/String;ZLjava/lang/Runnable;)V',
    })],
    require: 1, allow: 1,
  });
  const name = entry.slice('org/worldspeaker/mixin/'.length, -'.class'.length);
  const targets = {
    ServerCommandSourceOutputAccessor: 'net/minecraft/commands/CommandSourceStack',
    ChatMessageC2SPacketCaptureMixin: 'net/minecraft/network/protocol/game/ServerboundChatPacket',
    CommandExecutionC2SPacketCaptureMixin: 'net/minecraft/network/protocol/game/ServerboundChatCommandPacket',
    ChatCommandSignedC2SPacketCaptureMixin: 'net/minecraft/network/protocol/game/ServerboundChatCommandSignedPacket',
    SignedMessageCaptureMixin: 'net/minecraft/network/chat/PlayerChatMessage',
    ServerPlayNetworkHandlerInvocationMixin: 'net/minecraft/server/network/ServerGamePacketListenerImpl',
  };
  const expected = {
    ServerCommandSourceOutputAccessor: {
      worldspeaker$getCommandOutput: annotation('gen/Accessor', { value: 'source' }),
    },
    ServerPlayNetworkHandlerInvocationMixin: {
      worldspeaker$captureSignedChat: inject('handleChat', 'HEAD'),
      worldspeaker$captureUnsignedCommand: inject('handleChatCommand', 'HEAD'),
      worldspeaker$captureSignedCommand: inject('handleSignedChatCommand', 'HEAD'),
      worldspeaker$retireCaptureHandoffs: inject('onDisconnect', 'HEAD'),
      worldspeaker$attachChatReceipt: inject('getSignedMessage', 'RETURN', { cancellable: 1 }),
      worldspeaker$bindUnsignedCommandReceipt: bind('handleChatCommand'),
      worldspeaker$bindSignedCommandReceipt: bind('handleSignedChatCommand'),
    },
    SignedMessageCaptureMixin: {
      worldspeaker$copyUnsignedContent: inject('withUnsignedContent', 'RETURN'),
      worldspeaker$copyWithoutUnsigned: inject('removeUnsignedContent', 'RETURN'),
      worldspeaker$copyFilterMask: inject('filter(Lnet/minecraft/network/chat/FilterMask;)Lnet/minecraft/network/chat/PlayerChatMessage;', 'RETURN'),
      worldspeaker$copyFilterMaskEnabled: inject('filter(Z)Lnet/minecraft/network/chat/PlayerChatMessage;', 'RETURN'),
      worldspeaker$copyStrippedSignature: inject('removeSignature', 'RETURN'),
    },
  }[name] ?? {};
  const isMixinAnnotation = (value) => value.type.startsWith('Lorg/spongepowered/asm/mixin/');
  const classAnnotations = parsed.annotations.filter(isMixinAnnotation);
  const expectedClass = annotation('Mixin', { value: [{ class: `L${targets[name]};` }] });
  const actual = {};
  for (const method of parsed.methods) {
    const annotations = method.annotations.filter((value) =>
      isMixinAnnotation(value) && value.type !== 'Lorg/spongepowered/asm/mixin/Unique;');
    if (annotations.length) {
      if (annotations.length !== 1 || Object.hasOwn(actual, method.name)) {
        reject('mixin-native-target-invalid', `entry=${entry}; handler=${method.name}`);
      }
      actual[method.name] = annotations[0];
    }
  }
  if (stableJson(classAnnotations) !== stableJson([expectedClass]) ||
      stableJson(actual) !== stableJson(expected)) {
    reject('mixin-native-target-invalid', `entry=${entry}; expected reviewed native targets and injection arguments`);
  }
}

function isOfferingEntry(entry) {
  return /^org\/worldspeaker\/(?:bootstrap\/OfferingConversation(?:\$[^/]*)?|economy\/(?:MinecraftOffering[^/]*|WorldOfferingRepository(?:\$[^/]*)?|RepositoryAccessPolicy))\.class$/.test(entry);
}

function isAllowedClass(name) {
  return ALLOWED_API_CLASSES.has(name);
}

function isAllowedMember(ref) {
  if (ref.owner === 'net/minecraft/world/level/block/entity/BaseContainerBlockEntity' && ref.name === 'setItem' &&
      ref.entry !== 'org/worldspeaker/economy/MinecraftExchangeWorld.class') return false;
  return ALLOWED_API_MEMBERS.has(`${ref.owner}#${ref.name}${ref.descriptor}`);
}

function isGameApi(name) {
  return name.startsWith('net/minecraft/') || name.startsWith('net/fabricmc/') ||
    name.startsWith('com/mojang/brigadier/') || name.startsWith('com/mojang/authlib/');
}

function isClientApi(name) {
  return name.startsWith('net/minecraft/client/') || name.startsWith('net/fabricmc/fabric/api/client/') ||
    name === 'net/fabricmc/api/ClientModInitializer' || name.startsWith('org/worldspeaker/client/');
}

function classifyForbidden(owner, member) {
  const symbol = `${owner}#${member}`;
  if (/Custom(?:Packet)?Payload|PayloadTypeRegistry|ServerPlayNetworking/.test(owner) && /register|send|receiver/i.test(member)) return 'custom-payload-api-reference';
  if (/ResourcePack|ServerPack|PackTask/.test(owner) || /ResourcePack/i.test(member)) return 'resource-pack-api-reference';
  if (isSignedPlayerChatApi(owner) && !isAllowedSignedChatRead(owner, member)) return 'signed-player-chat-api-reference';
  if (/net\/minecraft\/(?:core\/(?:Registry|registries\/(?:Registries|BuiltInRegistries))|registry\/(?:Registry|Registries))$/.test(owner) && /register/i.test(member)) return 'custom-registry-api-reference';
  if (/fabricmc\/fabric\/api\/object\/builder\/v1\/.*Registry/.test(owner) && /register|build/i.test(member)) return 'custom-registry-api-reference';
  if (symbol.includes('net/minecraft/unused/')) return 'unknown-game-api-reference';
  return null;
}

function classifyForbiddenClass(name) {
  if (!isGameApi(name)) return null;
  if (name.startsWith('org/spongepowered/asm/mixin/')) return 'mixin-api-reference';
  if (/Custom(?:Packet)?Payload|PayloadTypeRegistry|ServerPlayNetworking/.test(name)) return 'custom-payload-api-reference';
  if (/ResourcePack|ServerPack|PackTask/.test(name)) return 'resource-pack-api-reference';
  if (isSignedPlayerChatApi(name) && !isAllowedSignedChatClass(name)) return 'signed-player-chat-api-reference';
  return null;
}

function isSignedPlayerChatApi(name) {
  return /SignedMessage|MessageSignature|PlayerChatMessage|ChatMessageC2SPacket|CommandExecutionC2SPacket|ChatCommandSignedC2SPacket|MessageType|FilterMask|ChatType|ServerboundChat(?:Command(?:Signed)?)?Packet/.test(name);
}

function isAllowedSignedChatClass(name) {
  return [
    'net/minecraft/network/chat/FilterMask',
    'net/minecraft/network/chat/ChatType',
    'net/minecraft/network/chat/ChatType$Bound',
    'net/minecraft/network/chat/PlayerChatMessage',
    'net/minecraft/network/protocol/game/ServerboundChatPacket',
    'net/minecraft/network/protocol/game/ServerboundChatCommandPacket',
    'net/minecraft/network/protocol/game/ServerboundChatCommandSignedPacket',
  ].includes(name);
}

function isAllowedSignedChatRead(owner, member) {
  const pair = `${owner}#${member}`;
  return [
    'net/minecraft/network/chat/FilterMask#isEmpty',
    'net/minecraft/network/chat/ChatType#CHAT',
    'net/minecraft/network/chat/ChatType$Bound#chatType',
    'net/minecraft/network/chat/PlayerChatMessage#filterMask',
    'net/minecraft/network/chat/PlayerChatMessage#sender',
    'net/minecraft/network/chat/PlayerChatMessage#signedContent',
    'net/minecraft/network/chat/PlayerChatMessage#hasSignature',
  ].includes(pair);
}

function addDescriptorClasses(descriptor, target) {
  const pattern = /L([^;<:]+)(?:<[^;]*>)?;/g;
  for (const match of descriptor.matchAll(pattern)) target.add(match[1]);
}

function validateConstantPool(cp, utf8, className, nameAndType, entryName) {
  for (let index = 1; index < cp.length; index += 1) {
    const value = cp[index];
    if (!value) continue;
    if (value.tag === 7 || value.tag === 8 || value.tag === 16 || value.tag === 19 || value.tag === 20) utf8(value.index);
    if (value.tag === 9 || value.tag === 10 || value.tag === 11) {
      className(value.first);
      nameAndType(value.second);
    }
    if (value.tag === 12) {
      utf8(value.first);
      utf8(value.second);
    }
    if (value.tag === 15) {
      const reference = cp[value.index];
      const expectedTags = value.kind >= 1 && value.kind <= 4 ? [9] :
        value.kind === 5 || value.kind === 8 ? [10] :
          value.kind === 6 || value.kind === 7 ? [10, 11] :
            value.kind === 9 ? [11] : [];
      if (!reference || !expectedTags.includes(reference.tag)) {
        reject('malformed-class', `entry=${entryName}; invalid method handle`);
      }
    }
    if (value.tag === 17 || value.tag === 18) nameAndType(value.second);
  }
}

function skipMembers(reader, cp, utf8, entryName, classes) {
  const count = reader.u2();
  if (count > 8192) reject('class-member-count-limit', `entry=${entryName}; count=${count}`);
  const members = [];
  for (let i = 0; i < count; i += 1) {
    const access = reader.u2();
    const name = utf8(reader.u2());
    const descriptor = utf8(reader.u2());
    addDescriptorClasses(descriptor, classes);
    const annotations = skipAttributes(reader, cp, utf8, entryName);
    members.push({ access, name, descriptor, annotations });
  }
  return members;
}

function skipAttributes(reader, cp, utf8, entryName) {
  const count = reader.u2();
  if (count > 8192) reject('class-attribute-count-limit', `entry=${entryName}; count=${count}`);
  const annotations = [];
  for (let i = 0; i < count; i += 1) {
    const name = utf8(reader.u2());
    const length = reader.u4();
    if (name === 'RuntimeVisibleAnnotations' || name === 'RuntimeInvisibleAnnotations') {
      const attribute = new ClassReader(reader.bytes(length), entryName);
      const annotationCount = attribute.u2();
      for (let j = 0; j < annotationCount; j += 1) {
        annotations.push(readAnnotation(attribute, cp, utf8, entryName, 0));
      }
      if (attribute.offset !== length) reject('malformed-class', `entry=${entryName}; trailing annotation bytes`);
    } else reader.skip(length);
  }
  return annotations;
}

function readAnnotation(reader, cp, utf8, entryName, depth) {
  if (depth > 16) reject('malformed-class', `entry=${entryName}; annotation nesting limit`);
  const type = utf8(reader.u2());
  const count = reader.u2();
  const values = Object.create(null);
  for (let i = 0; i < count; i += 1) {
    const name = utf8(reader.u2());
    if (Object.hasOwn(values, name)) reject('malformed-class', `entry=${entryName}; duplicate annotation element`);
    values[name] = readAnnotationValue(reader, cp, utf8, entryName, depth + 1);
  }
  return { type, values };
}

function readAnnotationValue(reader, cp, utf8, entryName, depth) {
  if (depth > 16) reject('malformed-class', `entry=${entryName}; annotation nesting limit`);
  const tag = String.fromCharCode(reader.u1());
  if (tag === 's') return utf8(reader.u2());
  if (tag === 'c') return { class: utf8(reader.u2()) };
  if (tag === 'e') return { enum: utf8(reader.u2()), value: utf8(reader.u2()) };
  if (tag === '@') return readAnnotation(reader, cp, utf8, entryName, depth + 1);
  if (tag === '[') {
    const count = reader.u2();
    return Array.from({ length: count }, () => readAnnotationValue(reader, cp, utf8, entryName, depth + 1));
  }
  const expectedTag = { B: 3, C: 3, I: 3, S: 3, Z: 3, D: 6, F: 4, J: 5 }[tag];
  if (!expectedTag) reject('malformed-class', `entry=${entryName}; invalid annotation tag=${tag}`);
  const value = cp[reader.u2()];
  if (value?.tag !== expectedTag) reject('malformed-class', `entry=${entryName}; invalid annotation constant`);
  // Only integral values are used by the reviewed annotations. Keep other
  // primitive values tagged so they cannot compare equal to an allowed integer.
  return expectedTag === 3 ? value.value : { primitive: tag };
}

class ClassReader {
  constructor(bytes, entryName) {
    this.buffer = bytes;
    this.entryName = entryName;
    this.offset = 0;
  }
  u1() { this.require(1); return this.buffer[this.offset++]; }
  u2() { this.require(2); const value = this.buffer.readUInt16BE(this.offset); this.offset += 2; return value; }
  u4() { this.require(4); const value = this.buffer.readUInt32BE(this.offset); this.offset += 4; return value; }
  bytes(length) { this.require(length); const value = this.buffer.subarray(this.offset, this.offset + length); this.offset += length; return value; }
  skip(length) { this.require(length); this.offset += length; }
  require(length) {
    if (!Number.isSafeInteger(length) || length < 0 || this.offset + length > this.buffer.length) {
      reject('malformed-class', `entry=${this.entryName}; truncated at byte=${this.offset}`);
    }
  }
}

function findEndRecord(bytes) {
  const minimum = Math.max(0, bytes.length - 65_557);
  for (let offset = bytes.length - 22; offset >= minimum; offset -= 1) {
    if (bytes.readUInt32LE(offset) !== 0x06054b50) continue;
    const commentLength = bytes.readUInt16LE(offset + 20);
    if (offset + 22 + commentLength !== bytes.length) continue;
    return {
      offset,
      diskNumber: bytes.readUInt16LE(offset + 4),
      centralDisk: bytes.readUInt16LE(offset + 6),
      diskEntries: bytes.readUInt16LE(offset + 8),
      entryCount: bytes.readUInt16LE(offset + 10),
      centralSize: bytes.readUInt32LE(offset + 12),
      centralOffset: bytes.readUInt32LE(offset + 16),
    };
  }
  reject('invalid-zip', 'end-of-central-directory record not found');
}

function readLocalEntry(archive, offset, name, centralFlags, centralMethod, compressedSize, uncompressedSize, crc, centralOffset) {
  requireRange(archive, offset, 30, 'local-entry-truncated');
  if (archive.readUInt32LE(offset) !== 0x04034b50) reject('invalid-local-entry', `entry=${name}`);
  const flags = archive.readUInt16LE(offset + 6);
  const method = archive.readUInt16LE(offset + 8);
  const localCrc = archive.readUInt32LE(offset + 14);
  const localCompressedSize = archive.readUInt32LE(offset + 18);
  const localUncompressedSize = archive.readUInt32LE(offset + 22);
  const nameLength = archive.readUInt16LE(offset + 26);
  const extraLength = archive.readUInt16LE(offset + 28);
  const localNameOffset = offset + 30;
  requireRange(archive, localNameOffset, nameLength + extraLength, 'local-entry-truncated');
  const localName = decodeEntryName(archive.subarray(localNameOffset, localNameOffset + nameLength), flags, name);
  if (localName !== name || flags !== centralFlags || method !== centralMethod) reject('local-central-entry-mismatch', `entry=${name}`);
  if (!(flags & 8) && (localCrc !== crc || localCompressedSize !== compressedSize || localUncompressedSize !== uncompressedSize)) {
    reject('local-central-entry-mismatch', `entry=${name}; size/crc`);
  }
  const localExtra = archive.subarray(localNameOffset + nameLength, localNameOffset + nameLength + extraLength);
  rejectZip64Extra(localExtra, name);
  const dataOffset = localNameOffset + nameLength + extraLength;
  if (dataOffset + compressedSize > centralOffset) reject('local-entry-out-of-bounds', `entry=${name}`);
  let descriptorLength = 0;
  if (flags & 8) {
    let descriptor = dataOffset + compressedSize;
    requireRange(archive, descriptor, 12, 'data-descriptor-truncated');
    if (archive.readUInt32LE(descriptor) === 0x08074b50) {
      descriptor += 4;
      descriptorLength = 16;
    } else {
      descriptorLength = 12;
    }
    requireRange(archive, descriptor, 12, 'data-descriptor-truncated');
    if (archive.readUInt32LE(descriptor) !== crc || archive.readUInt32LE(descriptor + 4) !== compressedSize ||
        archive.readUInt32LE(descriptor + 8) !== uncompressedSize) reject('invalid-data-descriptor', `entry=${name}`);
    if (dataOffset + compressedSize + descriptorLength > centralOffset) reject('local-entry-out-of-bounds', `entry=${name}`);
  }
  return { dataOffset, descriptorLength };
}

function rejectZip64Extra(extra, name) {
  let offset = 0;
  while (offset < extra.length) {
    if (offset + 4 > extra.length) reject('malformed-zip-extra', `entry=${name}`);
    const id = extra.readUInt16LE(offset);
    const length = extra.readUInt16LE(offset + 2);
    offset += 4;
    if (offset + length > extra.length) reject('malformed-zip-extra', `entry=${name}`);
    if (id === 1) reject('zip64-not-supported', `entry=${name}`);
    offset += length;
  }
}

function decodeEntryName(raw, flags, label) {
  if (!(flags & 0x800) && raw.some((byte) => byte > 0x7f)) reject('non-ascii-entry-name', `entry=${label}`);
  try { return new TextDecoder('utf-8', { fatal: true }).decode(raw); }
  catch { reject('invalid-entry-name', `entry=${label}`); }
}

function validateEntryName(name) {
  if (!name || name.startsWith('/') || name.includes('\\') || name.split('/').some((part) => part === '..' || part === '.')) {
    reject('unsafe-entry-name', `entry=${name}`);
  }
}

function parseJson(bytes, name) {
  if (!bytes || bytes.length > 256 * 1024) reject('metadata-size-limit', `entry=${name}`);
  try { return JSON.parse(bytes.toString('utf8')); }
  catch { reject('invalid-metadata', `entry=${name}`); }
}

function parseProperties(bytes, name) {
  if (!bytes || bytes.length > 64 * 1024) reject('metadata-size-limit', `entry=${name}`);
  const values = {};
  for (const line of bytes.toString('utf8').split(/\r?\n/)) {
    if (!line || line.startsWith('#') || line.startsWith('!')) continue;
    const separator = line.indexOf('=');
    if (separator <= 0) reject('invalid-metadata', `entry=${name}; malformed property`);
    values[line.slice(0, separator)] = line.slice(separator + 1);
  }
  return values;
}

function exactObjectKeys(object, keys) {
  return object != null && typeof object === 'object' && !Array.isArray(object) &&
    Object.keys(object).sort().join('\0') === [...keys].sort().join('\0');
}

function stableJson(value) {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (value != null && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stableJson(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

function requireRange(bytes, offset, length, code) {
  if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(length) || offset < 0 || length < 0 || offset + length > bytes.length) {
    reject(code, `offset=${offset}; length=${length}`);
  }
}

function checkDeadline(startedAt) {
  const elapsed = performance.now() - startedAt;
  if (elapsed > MAX_VERIFY_MILLIS) reject('time-limit', `elapsed>${MAX_VERIFY_MILLIS}ms`);
}

function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = crcTable[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function makeCrcTable() {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let value = n;
    for (let bit = 0; bit < 8; bit += 1) value = (value & 1) ? (0xedb88320 ^ (value >>> 1)) : (value >>> 1);
    table[n] = value >>> 0;
  }
  return table;
}

function safeReason(error) {
  return String(error?.code ?? error?.message ?? 'invalid compressed data').replace(/[\r\n\t]/g, ' ').slice(0, 160);
}

function reject(code, detail) {
  const error = new Error(`WS-SERVER-ONLY-REJECTED: ${code}: ${detail}`);
  error.code = code;
  throw error;
}

async function cli(argv) {
  if (argv.length !== 2 || argv[0] !== '--jar' || !argv[1]) {
    throw new Error('Usage: node tools/compat/verify-server-only.mjs --jar <artifact.jar>');
  }
  const result = await verifyJarWithWallClockLimit(argv[1]);
  process.stdout.write(`WS-SERVER-ONLY-PASS: sha256=${result.sha256} bytes=${result.bytes} entries=${result.entries} classes=${result.classes}\n`);
}

function verifyJarWithWallClockLimit(jarPath) {
  return new Promise((resolveResult, rejectResult) => {
    const worker = new Worker(new URL(import.meta.url), {
      workerData: { verifyServerOnlyWorker: true, jarPath },
    });
    let settled = false;
    const timeout = setTimeout(() => {
      if (settled) return;
      settled = true;
      void worker.terminate();
      rejectResult(new Error(`WS-SERVER-ONLY-REJECTED: time-limit: exceeded ${MAX_VERIFY_MILLIS}ms wall-clock budget`));
    }, MAX_VERIFY_MILLIS);
    const finish = (callback, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      callback(value);
    };
    worker.once('message', (message) => {
      if (message?.ok) finish(resolveResult, message.result);
      else finish(rejectResult, new Error(message?.error ?? 'WS-SERVER-ONLY-REJECTED: worker-failed: no result'));
    });
    worker.once('error', (error) => finish(rejectResult, error));
    worker.once('exit', (code) => {
      if (code !== 0) finish(rejectResult, new Error(`WS-SERVER-ONLY-REJECTED: worker-exit: code=${code}`));
    });
  });
}

if (!isMainThread && workerData?.verifyServerOnlyWorker === true) {
  try {
    parentPort.postMessage({ ok: true, result: verifyJar(workerData.jarPath) });
  } catch (error) {
    parentPort.postMessage({ ok: false, error: error.message });
  } finally {
    parentPort.close();
  }
} else if (isMainThread && process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  cli(process.argv.slice(2)).catch((error) => {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  });
}
