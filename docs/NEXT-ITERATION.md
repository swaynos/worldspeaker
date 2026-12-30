# Next iteration: continue from the authenticated exchange milestone

## Current private installation

On 2026-12-17 the owner directed deployment of the existing milestone and stopped
further automated Minecraft interactions. The private SMP now has the mod and
stock OpenClaw native channel installed for conversation, with exchanges explicitly
disabled. Zeus uses `openai/gpt-6-luna`, medium thinking and no fallbacks. This is
not release qualification or owner acceptance, and economic Discord administration
is not enabled. Preserve both existing sandboxes. See the
[private deployment record](qualification/private-conversational-2026-12-17.md)
and [operational runbook](private-conversational-operation.md).

The owner subsequently directed offline engineering to continue. This does not
authorize in-game automation or enabling exchanges. The installed runtime packages
remain the retained milestone artifacts. Source-only work now adds bounded,
request-scoped offering observations, private exact economic feedback and
selection-bound draft handling; see the [offering-context contract](offering-context.md).
It is not installed or accepted, and genuine revised negotiation remains unverified.
Further source-only [economic authority leases](economic-authority.md) prevent
expired/replaced grants and observations from reviving when identical prices
return. Paid-obligation recovery and restored-world evidence remain outstanding.

## Starting position

The development milestone demonstrated authenticated dialogue and an explicitly
confirmed **16 iron ingots for one diamond** exchange in an isolated restored SMP
world. Minecraft enforced valuation and container permissions, preserved unrelated
contents, recorded both receipts and rejected duplicate effects. This is not live
SMP deployment or production acceptance.

Implementation is committed through `795dc1b`; `786e17b` is the gameplay-tested
revision. The later wording correction and stale/revised-draft regression passed
offline tests but have not been retested with genuine inference. Do not rebuild
the native integration or exchange foundations from scratch.

The annotated source checkpoint is
`milestone/authenticated-exchange-2026-12-16`. Read the
[qualification record](qualification/authenticated-exchange-2026-12-16.md)
before interpreting test results or demonstration claims.

The older ABIL-04 handover and customized-host instructions were superseded by
this guide. Git history preserves them. Historical ability-contract and
qualification documents remain evidence of their own scope, not acceptance of
the current implementation.

## Architecture and ownership

- `src/main/java/org/worldspeaker/bootstrap/`: authenticated invocation,
  addressing, acknowledgements, publication and offering dialogue.
- `src/main/java/org/worldspeaker/economy/`: server-selected containers,
  immutable economic revisions, exact item plans, consent, durable exchange
  journal, world effects and recovery.
- `companion/src/native.mjs`: stock OpenClaw native channel, player-session
  routing, guarded request-scoped tools and final-response delivery.
- `companion/src/player-memory.mjs`: private player-scoped memory epochs,
  retention and revocation.
- `companion/src/world-observation.mjs`: bounded observations and nonbinding
  draft terms. Model output never grants execution authority.
- `companion/src/discord-admin.mjs`: current channel-posting permission checks
  and administration. A separate administrator allowlist is not the policy.
- `economy/`: private operator, registry/snapshot assessment, rational valuation,
  policy configuration and authenticated management endpoints. Checked-in
  configuration is generic starting data, not a production operator workspace.

Deploy the independently built Fabric mod on the Minecraft host and the native
companion on a separate stock OpenClaw host. Keep private startup configuration,
certificates, credentials, catalogue state and memory outside distributed source.
Keep historical customized OpenClaw recovery separate; do not patch either host
distribution to restore this milestone.

## Reproduce the build and checks

Use a fresh clone of the milestone tag. Required tools are Temurin
25.0.5.1+2-LTS, Gradle 9.8.2, Node 24.22.1, npm 11.19.1 and Python 3.9 or later.
The selected runtime is Minecraft 26.3, Fabric Loader 0.20.1, Fabric API
0.169.0+26.3 and stock OpenClaw 2026.12.4. Version changes require compatibility
review; do not silently substitute current releases.

Put the actual pinned executables on `PATH` and set `JAVA_HOME`. The checked-in
Gradle wrapper lacks its JAR; use the installed Gradle executable. From the
repository root:

```sh
npm ci --prefix tools --ignore-scripts --no-audit --no-fund
npm ci --prefix companion --ignore-scripts --no-audit --no-fund
node tools/abilities/generate-ability-contracts.mjs
node tools/unicode/generate-public-body-unicode.mjs
npm --prefix companion run build
export WORLDSPEAKER_TEST_GRADLE="$(command -v gradle)"
export WORLDSPEAKER_TEST_VOICE_JAR=/absolute/path/to/reviewed/voicechat.jar
gradle --offline --no-daemon --max-workers=1 -PlocalDevelopment=true --rerun-tasks check compatLoadHarnessJar
npm run test:economy
npm --prefix companion run typecheck
npm --prefix companion test
gradle --offline --no-daemon --max-workers=1 assembleProductionJar
node --test --test-concurrency=1 tools/compat/verify-server-only.test.mjs
node --test --test-concurrency=1 tools/abilities/*.test.mjs tools/compat/*.test.mjs tools/dialogue/*.test.mjs tools/presets/*.test.mjs
gradle --offline --no-daemon --max-workers=1 assembleProductionJar
sh companion/native/build.sh
sh tools/native-check/discord.sh
git diff --check
```

An uncached machine needs network access for the locked npm and Gradle
dependencies before an offline invocation can succeed. Do not copy generated
outputs from an old developer checkout. Java-to-TypeScript tests load real
`companion/dist/` fixtures. Build the companion before Java tests, otherwise the
full suite fails or skips cross-language checks. The initial closeout attempt
reproduced this missing-prerequisite failure; its logs remain in the private
evidence alongside the corrected-order run. Java tests also need the reviewed
Simple Voice Chat distribution; inspect JUnit XML for skips rather than assuming that
a zero exit code exercised voice compatibility. Never run Gradle or Node suites
that launch Gradle concurrently. Capture complete exit codes and preserve failed
logs before retrying.

`assembleProductionJar` must run without `-PlocalDevelopment=true`; verify the
packaged `LOCAL_DEVELOPMENT_ALLOWED` constant is the string `false`.
Toolchain guard tests deliberately rebuild development metadata, so rebuild the
production JAR after all tooling tests before retaining or distributing it.
Historical packaging reports are now tracked public summaries, not ignored files.
Follow [independent native builds](native-independent-build.md) for separate
Minecraft and plugin source inputs, packaged-host verification and its limits.
The Discord harness uses synthetic interactions and disposable mutual-TLS
operator state, not human-issued Discord messages.

## Reproduce gameplay safely

The private milestone evidence on the engineering host retains the isolated
launcher, gateway/server preparation and guarded authenticated-client input
harnesses. It also records endpoint, identity and runtime details that do not
belong in this public repository. The evidence entry point is the
`authenticated-exchange-2026-12-16` directory under
`worldspeaker-verification/milestones/`; use its `README.md` and checksums.
Temporary candidate checkouts and deployed test credentials are not prerequisites.

1. Restore a current world backup into an isolated server directory and use a
   separate port, online-mode authentication and an explicit test whitelist.
   Never perform interruption/corruption drills in the live world.
2. Build both packages from the selected revision. Create fresh private WSS
   credentials and correctly scoped TLS certificates. Credential text must be
   canonical unpadded encoding, without a trailing newline.
3. Provision the stock gateway's memory directory before startup, owned by its
   user with mode `0700`. Use private config files with mode `0600`.
4. Bind the dedicated Zeus agent to the native channel with
   `openai/gpt-6-luna`, medium reasoning and no fallbacks, using the existing
   authorized provider route. Never copy its authentication into source.
5. Prepare and activate a private catalogue. Enable the production exchange
   adapter explicitly with `-Dworldspeaker.exchange.enabled=true`. Wait for
   the actual registry, policy revision and authenticated peer to become ready.
6. Prepare a source barrel with 16 iron ingots in slot 0 and five dirt in slot
   8, plus a separate empty adjacent reward barrel in the same chunk. Record
   the authenticated player's inventory and both containers before acting.
7. Join with the existing authenticated Minecraft test client. Check its
   endpoint, focused window and authorized player UUID before any automation.
   Address Zeus, identify the looked-at barrel and consent to assessment.
8. Negotiate 16 iron ingots for one diamond. Minecraft must issue the exact
   payment, destination, transaction UUID and explicit acceptance command.
   Assessment consent is not collection consent.
9. Submit `/worldspeaker ask accept exchange <transaction UUID>` before its
   expiry. Verify the player-visible outcome, both containers, both receipts,
   journal `COMPLETED` state and zero outstanding obligations.
10. Repeat acceptance once and verify exactly one reward and no further
    collection. Preserve the five unrelated dirt blocks and player inventory.
    Capture denial/cancellation paths separately; never replay an uncertain
    operation just because an input harness timed out.

The first attempt at eight iron ingots failed valuation: iron was valued at
`1/16` diamond-equivalent, so eight iron equalled only half a diamond. Sixteen
iron met the configured parity floor. Do not change the economy to make the
old underpayment example pass.

## Recommended next engineering work

Finish and qualify the source-only inspected-offering/economic-review extension
before any separately authorized paired upgrade. The installed model still lacks
that context. Offline checks can establish parsing, permission freshness, exact
minimum-payment arithmetic, replacement-selection rejection and observation-tool
lease boundaries, but do not prove that natural counteroffers work with genuine
inference. Do not resume a gameplay demonstration without explicit permission.

Then continue in dependency order:

1. **Authority freshness and recovery:** invalidate stale selections and revoked
   policy before effects; distinguish operator-save acknowledgement from
   Minecraft-thread activation. Preserve paid obligations across catalogue
   replacement and interrupted payment/reward saves.
2. **Transaction coverage:** multi-slot and mixed-material payments, explicit
   separately authorized destinations, supported modified-item handling and
   deliberate treatment of shared containers. Current planning is one payment
   item, one reward item and a single slot, with the first accessible separate
   adjacent destination in the same chunk.
3. **Economy:** reconcile coverage counts; complete acquisition values,
   classifications, economic-cycle/exploit analysis, configurable pricing and
   progression-sensitive reward restrictions. The parity floor is exact
   rational arithmetic. Suggested negotiation bands and timeouts are not
   approved economic requirements.
4. **Administration and persistence:** qualify current Discord posting rights
   for every operation, real human-issued commands, revocation, obligation
   administration, whole-gateway memory restart/expiry and cross-player isolation.
   Source-only [memory-expiry hardening](player-memory.md) durably revokes an
   observed expired epoch instead of reviving it after a clock rollback; this is
   not deployed or a genuine model/multiplayer demonstration.
   Source-only [Discord posting-policy hardening](discord-administration.md)
   removes the plugin's second SDK sender allowlist and tests both the real SDK
   and stock native wrapper. A restrictive host gate is an incompatibility, not
   posting-based acceptance; preserve it until a compatible targeted configuration
   can be established without weakening unrelated host restrictions.
   The source-only descriptor reader now distinguishes stable ancestor security
   identity from unrelated sibling activity, retaining full source-file checks,
   trusted permissions, fixed bounds and the packaged helper pin; see compatibility
   documentation. This does not establish deployed race-safety.
5. **Release qualification:** restored-world recovery and rollback, independent
   installation, real multiplayer privacy, genuine Simple Voice Chat audio and
   representative player-visible latency under documented workload/failures.
6. **Production:** refresh and restore-check backups; rehearse deployment and
   rollback; deploy only under the relevant authorization; demonstrate live
   behavior and obtain explicit owner acceptance. Only then retire the two
   existing sandboxes and verify independence from them and the engineering host.

Non-item rewards are deferred. Never collect from player inventory. Model drafts,
component tests, simulated interactions and package installation are not proof
of a genuine gameplay outcome or production acceptance. Do not automatically
retry effects with uncertain outcomes.

## Failure and recovery

Keep failed runs distinct. The milestone preparation fixed two real startup
problems: newline-terminated peer credentials and an absent private memory
directory. Preserve logs and inspect process/port ownership before retrying.
`HOME` changes in the retained pinned build environment affect Git identity and
tool caches; perform repository commits using the normal account environment.

Before changing journal or receipt handling, reproduce the relevant restored
world drills and inspect both durable world attachments and journal stages.
Never erase an obligation, invent a refund or re-grant a reward to obtain a
green test. Use the existing console-only reconciliation boundary and its
authorization tests, not arbitrary world edits in production.

Source history, a verified recovery bundle, qualification evidence and the final
build artifacts are retained on the engineering host. The historical customized
OpenClaw recovery repository and production backups remain separate. The live
SMP, both existing sandboxes, stock OpenClaw agents and authentication are outside
this milestone's cleanup boundary.

## Source-only transport recovery

The [companion recovery extension](transport-recovery.md) is integrated for
offline qualification, not deployed or accepted as hosted recovery. It separates
outages from denial and fences retry intent; preserve production and exchange-off.
