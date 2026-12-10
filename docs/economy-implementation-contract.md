# Economy prototype implementation contract

This file defines the prototype's module and API contracts. Deployment details and
credentials belong outside this repository. No collection, grants, or world
effects are implemented by the economy.

## Module responsibilities

- `economy/src/core.mjs`, `economy/src/rational.mjs`, `economy/test/core.test.mjs`:
  pure deterministic engine and policy tests.
- `economy/src/operator.mjs`, `economy/src/config.mjs`, `economy/src/server.mjs`,
  `economy/web/`, `economy/config/`, `economy/schemas/`, operator tests:
  private file workflow, configuration and local UI.
- `src/main/java/org/worldspeaker/economy/` and server lifecycle integration:
  actual server discovery and automatic startup calculation.

## Pure engine API

Export from `core.mjs`:

- `canonical(value)`: canonical JSON; sort object keys, preserve ordered arrays.
- `digest(value)`: SHA-256 of canonical value.
- `buildEconomy(input)`: validates and returns `{schemaVersion:1,inputHash,hash,
  entries,taxonomy,coverage,policy,checks}`. The hash covers deterministic content
  without its own hash. Entries are sorted by `id`.
- `assess(catalogue, request, policy = catalogue.policy)`: returns a structured
  private hypothetical assessment, never effects.
- `diffCatalogues(before, after)`: sorted changes.

Input object:

```
{
 schemaVersion:1,
 snapshot:{schemaVersion:1,items:[{id,tags:[],components?:{},acquisition?:string}],
   recipes:[{id,inputs:[{id,count:"1"}],outputs:[{id,count:"1"}],
     returned?:[{id,count:"1"}],processingDE?:"0"}],coverage?:[]},
  taxonomy:{schemaVersion:1,families:[{id,members:[]}],classifications:[],
    nodes?:[{id,facet,label?}],relations?:[{type,from,to}]},
 baseline:{schemaVersion:1,values:[{id,value:"1",fixed?:true}]},
 rules:{schemaVersion:1,values:[{id,quantity:"64",value:"1/16",
     influence:"both"|"recipes"|"family"|"none"}],
   preferences?:[{family,multiplier:"5/4"}]},
 proposals:[{schemaVersion:1,id,snapshotHash,values:[{id,value, evidence:[],confidence}],
   classifications:[]}],
 calculation:{schemaVersion:1,familyWeight:"1/4",maxFamilyMovement:"1/2"},
 policy:{schemaVersion:1,prohibitions:[{id,targets:{items?:[],tags?:[],categories?:[]},
    deny:["accept_as_offering","grant_as_reward"],reason}]}
}
```

Values and recipe quantities are exact rational strings. Assessment item counts
must be positive integers. Reject malformed, non-finite, negative values and
nonpositive quantities. Ordinary diamond and diamond_block
are fixed at 1 and 9 when present. Snapshot contains registered items; fixtures
can add namespaced items and recipes and must be explicitly labeled.

Assessment request:
`{offering:[{id,count:"1",components?:{},contents?:[]}],
reward:[{id,count:"1",components?:{},contents?:[]}]}`
Nested contents use the same stack shape. Unknown components/contents must not
be silently stripped. Command block variants and minecart are denied by supplied
default policy. Explicit grants are not implemented. Prohibitions and unknown
value are different outcomes. Current policy is used even with an older catalogue.

## Configuration and operator workflow

`economy/config/worldspeaker.json` references a profile. The profile references
taxonomy base/ownerExtensions/generationPolicy, valuation baseline/calculationPolicy/
derivationPolicy/ownerRules, and exchangePolicy. References are relative to their
containing file and realpath-contained under config root. No remote retrieval.
The operator maps authored files and snapshot to the engine input above.
State snapshots, proposals, catalogues, reports and atomic active.json live in
an explicit private runtime state root. Content identity excludes timestamps/paths.
CLI commands: build, inspect, assess, diff, derive (saved response import or
bounded local provider via explicitly configured URL), activate, restore.
Expose no catalogue/DE routes to Minecraft chat. The bounded offering-repository
conversation exposes qualitative read-only conclusions only (see
[player/server assessment](player-server-assessment.md)). UI binds only loopback and uses
an explicit operator-private session token plus same-origin mutation validation;
this is operator transport protection, not a new Discord identity policy.

## Server discovery integration

On SERVER_STARTED, when JVM property `worldspeaker.economy.root` is set, write
`snapshot.json` under that private root (atomic, owner-only). Export actual
registry ids/tags and supported deterministic vanilla crafting/processing
recipes. Enumerate omitted recipe ids/types in coverage; no reflection-based
guessing of values. JSON recipe export may use Minecraft codecs to preserve raw
data, then normalization on Node can select supported types.

If `worldspeaker.economy.command` is explicitly configured, invoke that fixed
operator executable after snapshot export with arguments `build --root ROOT`.
No shell interpolation, no player data arguments. Launch on a dedicated background
worker; no blocking model call or calculation on a game tick. Bounded runtime,
sanitized outcome logs, no catalogue/secret logs. Startup failure disables the
economy, not existing dialogue. Configured root has `config/`, `state/` and
`snapshot.json`. Restarts reuse catalogue by content hash. No model call on startup.

## Validation requirements

Exact rational equality; reordering semantically unordered input arrays; local
dirt rule at 1/1024; bounded family influence; unaffected controls; anchors;
multiple outputs/returns; no free unknowns; cycle/conversion conflict detection;
stale proposal rejection; saved proposal replay; source/proposal/schema bounds;
blacklist renames and nested containers; component refusal; atomic activation;
snapshot compatibility on restore; no public leakage.

## Typed taxonomy

Node facets are `material`, `function`, `acquisition`, `production`, `progression`,
`state`, and `divine`. Relation types are `is_a`, `used_for`, `obtained_by`,
`produced_by`, `requires`, `state_of`, and `divine_affinity`.

Relations reference declared nodes or registered items. `is_a` points from child
to parent. It must remain within one facet and must be acyclic. Only `is_a`
inherits policy categories. Other relationship types do not propagate policy.
Only explicit families carry family price influence.

## Replay and conflicts

Store each complete input bundle under its content identity. Record the engine
source identity with it. Historical replay must calculate from that bundle,
without a model request or today's mutable configuration. Current activation
still requires compatible snapshot, configuration and engine identities.

Recipe alternatives are directed production paths. Do not equate every
alternative recipe. Require evidence for returned catalysts even when their net
consumption is zero. Detect amplifying cycles and invalidate affected non-fixed
values. Assessment must refuse a conflicted catalogue.
