# Private economy operator

This is an operator-only prototype. It calculates hypothetical catalogues and
assessments; it does not collect offerings, grant rewards, or apply world
effects. No economic routes are exposed to Minecraft chat.

## Private workspace

Create a private runtime root with `config/`, `state/`, and the server-exported
`snapshot.json`. Copy the bundled defaults into the runtime root; keep the
runtime root private to the operator account:

```sh
mkdir -m 700 -p "$ROOT"
cp -R economy/config "$ROOT/config"
mkdir -m 700 "$ROOT/state"
chmod -R go-rwx "$ROOT/config" "$ROOT/state"
```

Config references are resolved relative to their containing file and must
realpath inside `config/`. No remote config is fetched. Private state files,
catalogues, immutable input bundles, responses, reports, and activations are
written atomically with owner-only permissions under `state/`.

## CLI and reproducibility

```sh
node economy/src/operator.mjs build --root "$ROOT"
node economy/src/operator.mjs inspect --root "$ROOT"
node economy/src/operator.mjs assess --root "$ROOT" --request state/requests/example.json
node economy/src/operator.mjs diff --root "$ROOT" --before HASH --after HASH
node economy/src/operator.mjs replay --root "$ROOT" --hash CATALOGUE_HASH
# or select a saved engine input directly:
node economy/src/operator.mjs replay --root "$ROOT" --input INPUT_HASH
# fixture catalogues use their separate envelope namespace:
node economy/src/operator.mjs replay --root "$ROOT" --hash FIXTURE_HASH --mode fixture
node economy/src/operator.mjs activate --root "$ROOT" --hash HASH
node economy/src/operator.mjs restore --root "$ROOT"
```

Every successful build stores the complete engine input at
`state/inputs/<inputHash>.json`. Catalogue envelopes and build reports link to
that bundle and record the SHA-256 source identity of `core.mjs` and
`rational.mjs`. Historical replay verifies the bundle and deterministically
rebuilds it without reading mutable current config to calculate the catalogue.
Replay refuses when the current engine source differs. Its result marks whether
the historical catalogue is compatible with the current snapshot and config;
an incompatible historical result cannot be activated or restored.

Builds never activate automatically. Activation and restore require matching
snapshot, normalized config/source context, and engine source. Recipe conflicts
and proposal conflicts block activation; valid conversion cycles remain
diagnostics, and unresolved item values remain explicit unknown coverage rather
than failing the whole build.

## Minecraft adoption is a separate boundary

`activate`, policy edits and rollback change the private operator's selection or
configuration. They do not themselves prove that Minecraft has adopted the new
revision. Administrative replies state this explicitly. The console-only
`wsobligations` report includes the current Minecraft-owned economic state and
adopted context; no old acknowledgement or displayed status grants a transfer.
See [economic authority leases](../docs/economic-authority.md) for freshness,
revocation and the outstanding paid-obligation recovery boundary.

## Native OpenClaw derivation

Derivation is targeted: select registered IDs, not the whole registry. A prompt
contains only those IDs/tags, bounded adjacent recipes, relevant fixed baseline
anchors, optional authored acquisition observations for those IDs from
`valuation.derivationPolicy.acquisitionObservations`, and bounded allowed
taxonomy nodes/categories. It never copies arbitrary snapshot fields or private
config. Recipe evidence is not a model instruction; the engine remains the
deterministic valuation source.

```sh
mkdir -m 700 -p "$ROOT/state/inbox"
umask 077
node economy/src/operator.mjs derive-prompt --root "$ROOT" \
  --items demo:moon_crystal > "$ROOT/state/inbox/prompt.txt"
node /app/dist/index.js infer model run --local --agent "$AGENT_ID" \
  --prompt "$(cat "$ROOT/state/inbox/prompt.txt")" --thinking off --json \
  > "$ROOT/state/inbox/response.json"
node economy/src/operator.mjs derive --root "$ROOT" \
  --response state/inbox/response.json
node economy/src/operator.mjs build --root "$ROOT" --proposal PROPOSAL_ID
```

The OpenClaw response may use the native `{outputs:[{text:...}]}` envelope.
The operator unwraps the JSON values/classifications and binds proposal ID,
schema version, and context hash from the saved prompt manifest. Import is
rejected if the selected items, recipes, anchors, taxonomy/config, or snapshot
changed after prompt creation. The original response and normalized proposal
are saved separately with mode `0600`; replay never calls a model/provider.

For the synthetic `demo:moon_crystal`, configure the *separate demo workspace*
from the labeled fixture snapshot/baseline, and author its observation in that
workspace's derivation policy (not on a live snapshot item):

```json
{
  "id": "demo:moon_crystal",
  "evidence": [
    "fixture:crystal-acquisition",
    "4 iron at 1/32 each + gold at 1/4 + processing 1/8 = 1/2",
    "fixture:baseline"
  ]
}
```

The response is evidence-backed operator input, not a canned fixture result.
The sample IDs remain synthetic and are not Create compatibility evidence.
An optional loopback-only HTTP provider exists for CLI use when explicitly
configured; the UI uses the native prompt-and-import workflow and does not
launch a provider.

## Local operator UI

```sh
node economy/src/server.mjs --root "$ROOT" --port 8765
```

It binds only to `127.0.0.1`. Startup creates the private
`$ROOT/state/ui-access-token` file (`0600` in a `0700` state directory); the
server prints the path, never the token. A static `GET /` grants no access.
Unlock the page with the token, which is exchanged only by same-origin
`POST /session`; successful authentication returns an operator-private HttpOnly,
SameSite=Strict cookie. The token is never accepted in a URL.

The live catalogue filter searches item ID, category, and variant key before
display truncation and reports shown versus total matches. The owner-rule form
updates one exact rule atomically inside the referenced config root, validates
the candidate against the config schema and engine, then builds and displays a
content diff. It does not activate the result.

The UI separates the actual live snapshot from a synthetic six-chapter demo.
Fixture chapters are labeled synthetic and stored under `state/fixtures/`;
they never modify the live snapshot, proposal set, or live active catalogue.
The default prohibition targets only `command_block`, `chain_command_block`,
`repeating_command_block`, and `command_block_minecart`. Ordinary minecarts are
not prohibited by default; explicit owner-authored policy rules remain
supported.

The default taxonomy keeps existing price-influence families separate from a
typed graph of nodes and relations. Supported facets are material, function,
acquisition, production, progression, state, and divine; supported relations
include `is_a`, `used_for`, `obtained_by`, `produced_by`, `requires`, `state_of`,
and `divine_affinity`.

Run `npm run check` from the repository root for the operator and engine tests.

### Optional acquisition diagnostics (Minecraft 26.3)

Place the reviewed `metadata.json` in the private operator workspace as
`state/acquisition.json` (owner-only, mode 0600). The operator checks the exact
file SHA-256 and compatible snapshot hash in `ACQUISITION_26_3`. To qualify a
new pair, regenerate with `tools/economy/acquisition.py`, verify the loot and
recipe references against the new server and snapshot, and review both pins.

Status reports availability and counts. CLI `inspect` exposes `acquisition.byItem`;
search the live catalogue by loot table or returned container, or use
`/wsadmin inspect minecraft:honey_bottle` in the designated channel. Production
and consumption lists are recipe IDs; returned containers refer to the named
recipe. Loot references are conditional vanilla possibilities, not guaranteed
drops or evidence of active datapacks. Missing references do not prove an item
is unobtainable. This evidence never supplies prices or exchange permissions.
