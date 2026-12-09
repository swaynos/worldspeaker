# Private economy

## Purpose

Use this prototype to calculate private item values and assess hypothetical
exchanges. One ordinary diamond equals **1 diamond-equivalent (DE)**.
One diamond block equals **9 DE**.

The economy does not collect items, grant rewards, or change the world. A value
does not give permission to trade an item. A permitted assessment does not mean
that execution is available.

The configured character name is separate from the economy. “Zeus” is an example.

## Keep these files separate

Use one private runtime directory:

```
runtime/
  config/         authored configuration
  snapshot.json   loaded item and recipe evidence
  state/          generated inputs, proposals, catalogues and activation records
```

Copy `economy/config/` to `runtime/config/` before the first build. Set directory
permissions to `0700`. Set private file permissions to `0600`.
Do not store runtime files in a public web directory.

`config/worldspeaker.json` selects a profile. The profile links to taxonomy,
valuation, generation, derivation and exchange policies. References are local.
They must remain inside the configuration directory.

Do not edit generated catalogue files. Change an authored input and make a new
candidate. Keep the old candidate for comparison.

## Set an owner value

Use exact fraction strings. For example:

```json
{
  "id": "minecraft:dirt",
  "quantity": "64",
  "value": "1/16",
  "influence": "both"
}
```

This rule gives each dirt block a value of `1/1024` DE. The rule can influence
explicit related families and supported recipes. It does not multiply all prices.
Family movement is bounded and starts from the original baseline.

The diamond anchors remain fixed. A conflicting candidate must not become active.
Inspect each entry's source and calculation evidence before activation.

## Discover server content

Set these JVM properties on the dedicated server:

```
-Dworldspeaker.economy.root=/data/worldspeaker-economy
-Dworldspeaker.economy.command=/opt/worldspeaker-economy/start
```

The command must be a fixed executable. It receives `build --root ROOT`. The
startup worker does not use a shell. It does not call a model.

The exporter reads the loaded item registry, tags and supported recipes. It
writes a private snapshot. Unsupported recipe types and acquisition methods
appear as coverage gaps. Do not interpret a coverage gap as a zero price.

The engine uses directed production paths. A cheaper supported path can reduce a
non-fixed material value. Returned inputs and output quantities affect the
calculation. An unknown ingredient is not free. Ambiguous multiple-output
valuation remains unresolved.

An unchanged item returned in its original crafting slot is a catalyst, up to
the consumed count in that slot. A different item is a co-output. For example,
crafting cake consumes milk buckets and produces empty buckets. Empty buckets
must not subtract milk acquisition costs as if they were unchanged catalysts.
Unknown co-output values keep ambiguous calculations unresolved.

Synthetic examples under `economy/fixtures/` are test inputs. They are not evidence
that Create or another mod is installed or supported.

This prototype uses a full deterministic rebuild for each changed snapshot. It
does not use an incremental price cache. Recipe changes require a new export;
the current Java integration exports at server startup.

## Calculate and inspect

From the source directory:

```sh
node economy/src/operator.mjs build --root /absolute/runtime
node economy/src/operator.mjs inspect --root /absolute/runtime
node economy/src/server.mjs --root /absolute/runtime --port 8765
```

The private UI binds to `127.0.0.1`. Do not publish its port. Use its local
operator credential to open a session. Keep that credential out of URLs and
recordings.

A build creates a candidate. Activation is a separate private configuration
operation. It is not approval of an individual trade.

For a hypothetical assessment, use integer item counts. DE values may be
fractions. Inspect both the offering and the requested reward. If either side is
unknown or prohibited, do not treat the exchange as executable.

## Derive unfamiliar content

1. Select unfamiliar item IDs.
2. Create a bounded prompt from the saved evidence.
3. Run the prompt through the configured agent.
4. Import the saved response.
5. Inspect the validated proposal and build its candidate.

The proposal is a separate saved input. It is not an instruction to the server.
It cannot override fixed anchors, owner rules or prohibitions.

Replay uses the saved proposal. It does not call the model again. A new model
request creates a new proposal. If its source context changes, the old proposal
is stale and must not be silently reused.

Content hashes exclude paths and timestamps. Identical saved inputs must produce
identical catalogue hashes. Compare hashes and entry values when checking replay.

Keep the saved complete input bundle as well as the proposal. A historical replay
can reproduce an older calculation. It does not make that calculation compatible
with today's installed content.

Live assessment rejects a catalogue if its snapshot, engine, taxonomy or valuation
inputs changed. This check also applies when an operator selects an old hash.
A policy-only change takes effect on the next assessment.

To replay a saved calculation:

```sh
node economy/src/operator.mjs replay --root /absolute/runtime --hash CATALOGUE_HASH
```

For a fixture calculation, add `--mode fixture`. Keep fixture results separate
from installed-content evidence.

## Inspect special variants

A spawner is a productive asset. Its base item ID is not enough to describe it.
This prototype supports a limited exact `minecraft:block_entity_data` variant:
the block entity ID and `SpawnData.entity.id`. Other spawn properties remain
unresolved. Do not remove unknown components to force a match.

Value, permission and execution capability remain separate for every variant.

## Apply standing prohibitions

The default policy prohibits these IDs as offerings and rewards:

- `minecraft:command_block`
- `minecraft:repeating_command_block`
- `minecraft:chain_command_block`
- `minecraft:command_block_minecart`

A custom name does not change an item ID. Supported nested contents are checked.
Unrecognized contents remain unresolved. A prohibition does not spread backward
to ordinary crafting ingredients.

Future Discord authority comes from permission to post in the designated
administrator channel. This prototype does not implement Discord, user-ID
allowlists, role checks or per-trade confirmations.

## Recover

Do not activate a failed candidate. Retain the last compatible active version.
An old version is not compatible merely because its file still exists.

Use the private activation history to restore a compatible version. Check the
current snapshot and current policy. If the snapshot changed, rebuild against
the current evidence first.

For container recovery, use the deployment's documented service-management
procedure. A stopped OpenClaw generation needs fresh enrollment. Do not delete
activation locks or repeat an activation whose outcome is unknown.

Keep a verified cold backup and the previous image before deployment. Limit
rollback to the Worldspeaker services in that deployment. Unrelated services
and worlds are outside its scope.
