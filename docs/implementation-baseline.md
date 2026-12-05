# Implementation baseline

Date: 2026-12-04. Source base: `3245cb9`.

Status: **Incomplete. Not qualified for release.**

## Fresh local verification

Environment: macOS ARM64, Temurin 21.0.3+9-LTS, Node 24.22.1,
npm 11.19.1. These are P0 development results, not P2 qualification.

| Command | Result |
| --- | --- |
| `./gradlew --offline --no-daemon --console=plain --max-workers=1 -PlocalDevelopment=true --rerun-tasks check compatLoadHarnessJar` | Exit 0; build, contracts, preset and server-only checks passed. |
| `npm --prefix companion run typecheck` | Exit 0. |
| `npm --prefix companion test` | Exit 0; 187 compiled tests and 3 schema/package tests passed; no skips. |
| `node --test --test-concurrency=1 tools/abilities/*.test.mjs tools/compat/*.test.mjs tools/dialogue/*.test.mjs tools/presets/*.test.mjs` | Exit 1; 159/163 passed; four fixture-build failures. |
| `node --test --test-concurrency=1 tools/compat/candidate-companion-freshness-boundary.test.mjs tools/compat/release-gate-regression.test.mjs tools/compat/verify-server-only.test.mjs` | After the fixture repair: exit 0; 31/31 passed; no skips. |

The aggregate's nested Java test run left 81 JUnit suites with 546 tests,
zero failures, zero errors, and zero skips in `build/test-results/test`.

## Fixture repair

Three tooling files forced child Gradle builds to use `.compat-cache/gradle`
when `GRADLE_USER_HOME` was absent. The normal build used Gradle's default
cache. Four offline fixture builds could not resolve their locked dependencies
and stopped before the intended package-boundary assertions.

The fixture processes now inherit the environment unchanged. An explicit
`GRADLE_USER_HOME` still works. Otherwise they use the same Gradle default as
the main build.

The focused retest reached and verified stale-companion rejection,
stale-inner-preset rejection, missing-release-approval rejection, and
server-only JAR rejection at the actual assembly boundaries. Existing output
preservation assertions passed. Production release checks were not weakened.
The complete aggregate was not rerun after this test-only repair.

## Remaining acceptance work

This baseline does not complete ability implementation, persona isolation,
durable recovery, live integration, performance qualification, or human
evaluation. Passing tests that assert an ability is unavailable do not prove
that ability works. The companion suite also contains a passing negative
control for the known blocked private-persona publication path.

Provider-backed validation requires a selected test provider/model, private
credential provisioning, and an authorized spending limit. Minecraft runtime
tests require the user's EULA authorization. Final online-mode qualification
and human evaluation require real accounts and consenting participants.

No remote sandbox was started during this baseline run. The earlier sandbox
creation, health check, and removal verified only the standalone OpenClaw host.

## ABIL-04 owner accounting extension

Three new `AbilityLimitOwnerTest` cases exercise the production owner/ledger
boundary through the existing isolated simulation seam:

1. A replacement owner with a different grant, request, invocation, connection,
   player object, and configuration object cannot bypass the same requester's
   Observe reservation. Rejection preserves the complete ledger snapshot.
   Retirement of the unstarted original permits the replacement request.
2. Retirement before start invalidates the retained token and old handle.
   No hold, in-flight task, or charge remains.
3. Retirement after read start preserves in-flight work and charges. Advancing
   the injected clock by 31 seconds and running cleanup does not imply task
   settlement. A replacement owner's new request is still concurrency-limited.

Verification command:

```sh
./gradlew --offline --no-daemon --console=plain --max-workers=1 -PlocalDevelopment=true test --tests org.worldspeaker.bootstrap.AbilityLimitOwnerTest --tests org.worldspeaker.bootstrap.AbilityLimitLedgerTest --tests org.worldspeaker.bootstrap.AbilityRequestAuthorityTest --tests org.worldspeaker.WorldspeakerServerAbilityLimitLedgerLifecycleTest
```

Result: exit 0; `BUILD SUCCESSFUL in 36s`. JUnit reports 35 tests across four
suites, zero failures, errors, or skips: owner 9, ledger 21, authority 4, server
ledger lifecycle 1. No production defect was reproduced by these additions.

This does not finish the ABIL-04 matrix. Remaining review includes cross-target
and character-limit owner cases, fresh query IDs within one live request,
invocation-consumption controls, changed session/generation values, and the
mapping from direct-ledger charged-failure/unknown-outcome tests to owner paths.
Display aliases are not ability identifiers; their ingress-to-owner mapping
needs separate evidence. Damage execution is deliberately rejected before
reservation by the current owner because qualified health/suppression facts
are unavailable. Do not bypass that rejection to manufacture owner-level damage
coverage. Direct-ledger mode tests and owner fail-closed tests have different
evidence scopes.

These synthetic tests do not execute a world read, publish an ability result,
prove live authentication, or establish restart durability. ABIL-05 work has
not started in this verification increment.

### Additional owner matrix results

The next increment adds five owner tests. It supersedes the corresponding
pending cases above, but not the remaining activation or live-test restrictions.

| Case | Observed disposition |
| --- | --- |
| Observe: same requester, different target and fresh query ID | Second reservation rejected for concurrency; complete ledger snapshot unchanged. Original query replay does not add a hold. Releasing the unstarted hold permits the distinct query. |
| Lightning: different requesters and different targets | Character-wide concurrency rejects the second request without partial requester/target accounting. Original retirement permits the second request. |
| Lightning: fresh action ID in an already-started invocation | No second reservation or charge; a second start is refused. Retirement preserves unsettled in-flight work. |
| Existing handle with a changed epoch, service generation, gate generation, or peer generation | All four mismatches return stale context without changing ledger state. Matching context remains admissible as a positive control. |
| New owner with a valid new epoch or generation | All four internally matching replacement admissions still encounter the shared requester reservation. Original retirement permits replacement admission. |

Final command for this increment:

```sh
./gradlew --offline --no-daemon --console=plain --max-workers=1 -PlocalDevelopment=true test --tests org.worldspeaker.bootstrap.AbilityLimitOwnerTest --tests org.worldspeaker.bootstrap.AbilityLimitLedgerTest
```

Exit 0; `BUILD SUCCESSFUL in 6s`. JUnit: owner **14/14**, ledger **21/21**;
zero failures, errors, or skips. No production defect was reproduced.

Accounting evidence now includes direct-ledger tests for charged failure
(`startChargesIntervalsAndFailureDoesNotRefund`), unknown-task liveness
(`unprovedUnknownTaskRetainsInflightUntilProvenButKeepsEndpointPins`), unknown
invocation pins (`invocationIdentityAndUnknownPinsAreConservative`), and
requester/target rate contenders. Those 21 ledger tests passed in this run.
The owner has no production outcome-completion API yet, so this is not evidence
that a real executor reports failures or unknown outcomes correctly.

Remaining ABIL-04 dispositions:

- **PASS, scoped accounting:** new cross-target Observe contention, distinct
  Lightning requester/target character contention, query replay/distinction,
  consumed-invocation protection, stale-context rejection, and valid replacement
  epoch/generation contention.
- **Existing scoped evidence:** pre-start revocation, retirement versus start,
  normal issuer transient hold/release, and direct-ledger rate/unknown controls.
- **Still unverified at owner level:** target-only Lightning contention after
  a settled operation, and the complete
  narrowed-grant/mode/alias combination matrix. The current owner cannot settle
  a real operation; damage mode remains unavailable before reservation.
- **Not claimed:** live authentication, real session reset, persistence across
  JVM restart, authoritative observations/effects, result delivery, or release
  qualification.

Do not treat this increment as final ABIL-04 acceptance. ABIL-05 has not started.

A sixth added case, `seventeenIndependentObserveOwnersShareSixteenCharacterSlots`,
then verified the Observe character ceiling through 17 independent owners and
requesters. The first 16 acquired holds. The seventeenth was concurrency-limited
with an unchanged ledger snapshot. Releasing one hold admitted the waiting owner.
Retiring all requests left zero holds and zero charges.

The same Gradle command with only
`--tests org.worldspeaker.bootstrap.AbilityLimitOwnerTest` passed afterward:
exit 0, `BUILD SUCCESSFUL in 7s`, **15 owner tests passed**. This closes the
owner-level Observe character-ceiling gap; it does not repeat or supersede the
separate 21-test ledger result above.

### Target settlement, grant, mode, and alias dispositions

The next increment resolves the remaining accounting questions by evidence
scope. It does not declare unsupported execution paths accepted.

| Question | Disposition and evidence |
| --- | --- |
| Alternate Lightning grant/revision with narrower range | Owner test `alternateLightningGrantCannotBypassHoldAndDamageNeverInstallsPartialAccounting` passes. The same requester's visual request cannot bypass an existing hold. Rejection preserves the entire snapshot. |
| Damage mode with an explicit damage grant | The same owner test rejects damage both during contention and after release. It creates no hold, charge, or invocation consumption. The same invocation can subsequently reserve visual-only work. Successful damage remains unsupported, not passed. |
| Target-only cooldown after settlement | Ledger test `settledTargetCooldownSurvivesEveryModePairAndChangedGrantAndOwner` passes all four visual/damage mode pairs. After confirmed settlement, a new requester, owner, grant, policy revision, and generation still encounter the original target's 90-second cooldown. At 61 seconds the retry is 29 seconds; an unrelated pair succeeds; the original target succeeds at exactly 90 seconds. Rejection installs no partial state. |
| Owner-level target-only post-settlement flow | Unsupported. `AbilityLimitOwner` has no outcome-settlement bridge. Its normal reservation path releases immediately and denies execution; only isolated test owners can retain/start holds. Do not invent a production settlement path solely to claim coverage. Real settlement and target-cooldown integration remain executor/recovery prerequisites. |
| Display aliases and names | `CharacterIdentityContractTest.presentationReloadPreservesJavaKeyAndTheActualSdkSharedGameRoute` passes with no skip. Actual private config reload changes names/aliases/style but preserves binding and the SDK route. Ledger node keys use kind plus requester/target/character identity, not aliases, mode, or grant ID. This is compositional config/route/accounting evidence, not a live alias-to-effect test. |
| Normal issuer behavior | Both selected `SmokeConversationLifecycleTest` cases pass: transient hold/release without charge, world execution, or result publication; and refusal when Lightning protection or damage-health facts are unavailable. |

Verification command:

```sh
./gradlew --offline --no-daemon --console=plain --max-workers=1 -PlocalDevelopment=true test --tests org.worldspeaker.bootstrap.AbilityLimitOwnerTest --tests org.worldspeaker.bootstrap.AbilityLimitLedgerTest --tests org.worldspeaker.integration.CharacterIdentityContractTest --tests org.worldspeaker.bootstrap.SmokeConversationLifecycleTest.normalPrivateIssuerPerformsAndImmediatelyReleasesTheProductionAccountingHold --tests org.worldspeaker.bootstrap.SmokeConversationLifecycleTest.normalPrivateIssuerDoesNotHoldLightningWithUnknownProtectionOrMissingDamageHealth
```

Final result: exit 0, `BUILD SUCCESSFUL in 7s`. **41/41 tests passed**, with
zero failures, errors, or skips: ledger 22, owner 16, lifecycle 2, identity 1.

The first run failed the new ledger test's final boundary assertion. The test
had reused one operation identity for its unrelated-target positive control
and later original-target attempt. That conflicted with the immutable-intent
contract. The control now uses separate requester/request/invocation/operation
IDs. The corrected test passes all four mode pairs. The original 40/41 result
was preserved in a private temporary JUnit snapshot before rerunning. This was
a test-fixture defect; no production change or weakened assertion was needed.

All named remaining accounting cases now have explicit scoped dispositions.
Production owner settlement, damage execution, live alias invocation, and JVM
restart durability remain unsupported/unverified as stated above. This does
not close runtime ABIL-04 acceptance. ABIL-05 implementation has not started.

## ABIL-05 first implementation increment

The existing ABIL-05 plan and complete ability contract were reviewed before
implementation. The plan's old concurrent-builder restriction and deleted
temporary Node path are historical; this increment uses the verified installed
Node 24.22.1 and current completed accounting interfaces.

Added:

- `AbilityResultEmitter.java`: fixed-order encoding of the existing immutable,
  validator-created Observe/Lightning result variants. Mandatory nullable fields
  remain explicit. Java floats use `Float.toString`; no values are clamped.
  Every append checks the 4,096-byte budget before growing the output.
  ASCII JSON escaping makes encoded byte accounting exact. Fixed typed traversal
  has depth at most four and fewer than 128 nodes; Lightning has at most two steps.
  Completed bytes pass the production validator again. Encoding failures are
  separate from execution outcomes. Returned byte arrays are defensive copies.
- `AbilityResultEmissionTest.java`: actual emitter round trips, stable canonical
  encoding, immutable output, nine states, 17 reasons, and both Java/ECMAScript
  float32 forms. Tests compare raw health/max-health bits, including subnormals,
  finite maximum, and the documented ECMAScript negative-zero sign loss.
- `tools/abilities/ability-result-parity.mjs`: a bounded offline child validates
  exact Java-emitted bytes with the compiled production TypeScript validator.
  It compares complete decoded structures, explicit nulls, and normalized
  float32 fields. It does not contact OpenClaw or publish any result.

Verification:

```sh
./gradlew --offline --no-daemon --console=plain --max-workers=1 -PlocalDevelopment=true test --tests org.worldspeaker.ability.AbilityResultEmissionTest --tests org.worldspeaker.ability.AbilityResultValidationTest
./gradlew --offline --no-daemon --console=plain --max-workers=1 -PlocalDevelopment=true check
```

Both commands exited 0. Full check: `BUILD SUCCESSFUL in 1m 36s`,
**559 tests passed**, zero failures, errors, or skips. The actual Node bridge
reported `JAVA_TS_EMISSION_PARITY_PASS 133`. Contract, preset, and remapped
server-only verification also passed.

The emitter is not an authoritative producer: its inputs currently come from
the existing result validator, not a qualified WORLD/STATE adapter. It cannot
create world UUID mappings or prove execution. No runtime caller, ability tool,
wire operation, SDK injection, or private result delivery was enabled.

Remaining ABIL-05 work includes the closed owner-local decision type, private
owner integration, fail-closed delivery tracking, explicit encoder-boundary
negative coverage, and delivery lifecycle/privacy tests. UUID mapping,
authoritative WORLD/STATE production, and supported private OpenClaw result
context remain activation prerequisites. This increment is not story acceptance.

## ABIL-05 owner-local decision adapter

Added `LocalAbilityDecision`, a closed local refusal value with 14 reasons.
Its kind is `local_validation_decision`; its status is always `rejected`.
It has no authoritative world identity, query/action identity, execution facts,
or success state. Only `RATE_LIMITED` accepts a retry value, from 0 through
30,000 ms inclusive; absent or unreportable waits stay null. Mapping from the
existing deny-only gate preserves its actual reason and retry value.

`AbilityRequestAuthority.Owner.decideLocal` verifies its exact opaque handle,
expected context, current admission, and requester before parsing. It evaluates
valid intent through the existing owner proposal and ability gate, then rechecks
authority after callbacks. The private-constructor envelope copies event,
invocation, request, audience, original capture time, and live/synthetic origin
from the owner's admission. Model input cannot supply these values. Stale,
foreign, retired, or mismatched handles return no correlated envelope.
Malformed input and unsupported contracts produce local decisions only.

`SmokeConversation.evaluateLocalAbilityDecision` connects this adapter to the
existing private issuer. It creates no result frame, publication, SDK context
injection, or execution permit. Decisions are not retained in a new queue.

New tests exercise:

- All allowed reasons, null rejection, forbidden outcome reasons, and retry
  values -1, 0, 30,000, and 30,001 for every local reason.
- Exact gate reason/retry mapping.
- Owner-derived event/request/invocation/audience/time/origin correlation.
- Real accounting contention mapped to `CONCURRENCY_LIMITED` without a retry.
- Malformed identity-spoofing input and unsupported contract versions without
  extra accounting work.
- Foreign owner, mismatched context, stale and retired handles.
- Revocation within the fresh-facts callback, preventing an envelope and hold.
- The actual private issuer's transient hold/release, zero charge/in-flight
  work, and zero `ability.result` frames.

Final verification:

```sh
./gradlew --offline --no-daemon --console=plain --max-workers=1 -PlocalDevelopment=true check
```

Exit 0; `BUILD SUCCESSFUL in 1m 37s`. **564 tests passed**, zero failures,
errors, or skips. Contract, preset, and remapped server-only checks passed.

Remaining ABIL-05 work includes local-decision encoding and TypeScript
consumption, bounded delivery tracking and eligibility, encoder boundary tests,
and delivery lifecycle/privacy tests. This adapter does not settle actions,
produce authoritative results, or enable private delivery. Live qualification
and the WORLD/STATE/private-context prerequisites remain open.

## ABIL-05 local-decision encoding and TypeScript validation

Added `LocalAbilityDecisionCodec.java` and
`validateLocalAbilityDecisionBytes` in `companion/src/ability-validation.ts`.
The payload has exactly `kind`, `status`, `reasonCode`, and `retryAfterMs`.
Correlation remains outside this value in the existing owner envelope.

Java emits fixed-order JSON using only closed constants, enum names, and a
bounded integer. Every encodable local value is under 160 bytes; arbitrary
strings, maps, recursion, and identity fields cannot enter the encoder. Both
decoders enforce 4,096 input bytes, depth eight, strict UTF-8, no BOM, duplicate
key rejection, exact fields, the 14 local reasons, and rate-only nullable retry
values from 0 through 30,000. Java checks exact decimal integer conversion;
TypeScript uses the existing raw-token-aware strict parser before numeric checks.
TypeScript returns a new frozen value.

`LocalAbilityDecisionCodecTest` feeds actual Java-emitted and mutated bytes to
both production validators through `tools/abilities/local-decision-parity.mjs`.
Its 182 cases cover every reason, actual encoded retry endpoints, forbidden
outcome reasons, missing/unknown/duplicate and escaped-duplicate fields,
identity spoofing, wrong types, rounded-fraction traps, mathematical exponent
integers, invalid UTF-8, BOM, depth overflow, and exact 4,096/4,097-byte inputs.
The bridge compares accepted values and exact field sets, and checks freezing.

Verification commands:

```sh
npm --prefix companion test
./gradlew --offline --no-daemon --console=plain --max-workers=1 -PlocalDevelopment=true check
```

Both exited 0. Companion: **187 + 3 tests passed**, no skips. Full Gradle check:
`BUILD SUCCESSFUL in 1m 36s`, **565 tests passed**, zero failures, errors, or
skips. Child evidence: `JAVA_TS_LOCAL_DECISION_PARITY_PASS 182`.
Contract, preset, and server-only checks passed.

No execution path, transport operation, result-send queue, SDK injection, or
private delivery was enabled. Codec validity is not owner authority.
Remaining ABIL-05 work includes bounded delivery tracking/eligibility,
authoritative-result encoder boundary negatives, and delivery lifecycle/privacy
tests. Full product acceptance and live qualification remain incomplete.

## ABIL-05 bounded owner-local delivery tracking

Added package-private `AbilityResultDelivery`. The production constructor has
no sink, returns `UNAVAILABLE` for an eligible local decision, and retains zero
send records. Only an explicitly isolated owner can construct a test sink.
This increment tracks local-decision payloads, not authoritative WORLD/STATE
results; it exposes no OpenClaw operation.

The isolated tracker binds records to the exact owner handle and expected
context. It verifies current requester authority and strict deadline eligibility
before admission, immediately before handoff, and after the synchronous sink
returns. Original attribution and deadline cannot be replaced on a retry.
Keys contain operation UUID and transition number within the owner scope.
Identical bytes are inert; conflicting bytes are rejected. Receiver mutation
cannot change retained content.

Limits are 17 retained request handles, 32 records per handle, and a 3 MiB
charged metadata budget. Each record charges its encoded bytes plus 1,024 bytes
of metadata allowance. The fixed count and 4 KiB payload bounds constrain this
accounting below 3 MiB; this is not a measurement of JVM heap overhead. Tests
can select a smaller byte budget to exercise exact exhaustion. Overflow does
not evict existing identity. Explicit cleanup requires actual owner retirement;
temporary stale facts cannot erase uncertain-delivery records.

Delivery states remain separate from execution outcomes:
`NOT_ATTEMPTED`, `SUBMITTED`, `CONFIRMED_HANDOFF`, `FAILED_BEFORE_HANDOFF`,
and `UNKNOWN_HANDOFF`. Sink exceptions and expiry during a handoff record
uncertainty. A duplicate never invokes the sink again. Confirmed handoff
means only that the isolated sink returned its receipt, not model use or
player receipt. Cleanup never changes the ability ledger.

Six executable tests in `AbilityLimitOwnerTest` cover:

1. Production unavailability with zero retained records; isolated positive
   handoff, byte-copy isolation, deduplication, conflict, and deadline extension.
2. Foreign owner, mismatched context, stale facts, cancellation/retirement,
   and exact expiry without a sink call.
3. Throw-after-accept and expire-during-handoff uncertainty, no automatic
   retry, and no eviction while the owner still retains the handle.
4. Exact 32-record and charged-byte capacity, with existing records preserved.
5. Exact 17-request capacity, explicit retirement cleanup, and later admission.
6. Expiry at the final pre-sink check, zero handoffs, and retained
   `FAILED_BEFORE_HANDOFF` disposition.

Verification:

```sh
./gradlew --offline --no-daemon --console=plain --max-workers=1 -PlocalDevelopment=true check
```

Exit 0; `BUILD SUCCESSFUL in 1m 37s`. **571 tests passed**, zero failures,
errors, or skips. Contract, preset, and remapped server-only checks passed.

Remaining delivery scope: authoritative-result eligibility and snapshot-age
checks, actual asynchronous host boundaries, TypeScript-side delivery tracking,
and actual-host private-context qualification. The isolated sink does not prove
those properties. Production private delivery and ability execution remain
disabled. Encoder boundary negatives and full product acceptance remain open.

## ABIL-05 Observe result eligibility and freshness

Extended `AbilityResultDelivery` with structured Observe result eligibility.
Production `deliverResult` returns `UNAVAILABLE` and retains no send record.
An isolated tracker can capture explicitly synthetic identity/freshness evidence
bound to its exact handle and expected context. No production evidence factory
or configured-ASCII-to-UUID conversion was added.

Before an isolated handoff, the adapter validates actual result bytes and
matches server/world/character UUIDs, request/invocation/epoch, captured policy
revision, target UUID, and observation epoch milliseconds. Current-access and
material-fact checks are separate from payload validation. Observation age uses
local monotonic nanoseconds, never subtraction of clocks from separate epochs.
Age 0 through 2,000,000,000 ns is eligible; a negative age or one nanosecond
beyond that limit is rejected. The request's strict deadline can expire sooner.
Checks run before deduplication, immediately before handoff, and after the
synchronous sink returns. Exact content repeats remain inert; conflicting
content cannot replace the first retained result.

Three added owner tests exercise:

- Snapshot ages -1 ns, 0, 2 seconds minus 1 ns, exactly 2 seconds, and 2 seconds
  plus 1 ns; exact request expiry and independent epoch/local-time values.
- Production unavailability, foreign tracker/request contexts, all six
  identity-field substitutions, policy/target/observation-time mismatches,
  valid handoff, exact duplicate, conflicting facts, and revoked access even
  for a cached result.
- Snapshot expiry or owner cancellation during handoff. Both retain
  `UNKNOWN_HANDOFF`; neither permits a replay or claims client receipt.

The test payloads come through the actual Java validator and emitter. The
synthetic mapping is deliberately explicit, not claimed as authoritative WORLD
evidence. Lightning is refused by this context: durable step evidence and
qualified execution-world bounds require a different future authority source.

Verification:

```sh
./gradlew --offline --no-daemon --console=plain --max-workers=1 -PlocalDevelopment=true check
```

Exit 0; `BUILD SUCCESSFUL in 1m 39s`. **574 tests passed**, zero failures,
errors, or skips. Contract, preset, and server-only checks passed.

Remaining scope includes asynchronous eligibility/handoff boundaries,
TypeScript delivery tracking, Lightning outcome authority and recovery,
authoritative-result encoder boundary negatives, and actual-host private
context qualification. Production execution/private delivery remain disabled.
This is scoped offline eligibility evidence, not ABIL-05 or product acceptance.

## ABIL-05 asynchronous isolated handoff

`AbilityResultDelivery` now supports an isolated asynchronous sink. It records
`SUBMITTED` before invoking that sink and retains the future with the bounded
deduplication record. Pending duplicates do not invoke the sink again.
`completePending` does not wait: the owner calls it on its normal evaluation
thread. Completion threads do not run authority or game-state callbacks.
The adapter rechecks authority, deadline, and snapshot freshness before accepting
a completed receipt. Lost eligibility, exceptional/cancelled completion, and
unknown receipts become `UNKNOWN_HANDOFF`. Later completion cannot reverse
that disposition. Production still has no sink or enabled private delivery.

Two tests cover pending duplicates, nonblocking pending checks, actual
other-thread completion, owner-thread-only freshness callbacks, successful
completion, cancellation, deadline expiry, snapshot expiry, access revocation,
changed peer generation, exceptional/cancelled futures, and unknown receipts.
Each failure case checks that late confirmation cannot restore certainty and
that the sink is invoked only once. Retirement releases the retained metadata.

Verification:

```sh
./gradlew --offline --no-daemon --console=plain --max-workers=1 -PlocalDevelopment=true test --tests org.worldspeaker.bootstrap.AbilityLimitOwnerTest
./gradlew --offline --no-daemon --console=plain --max-workers=1 -PlocalDevelopment=true check
```

Both exited 0. Full check: `BUILD SUCCESSFUL in 1m 36s`;
JUnit XML totals: **576 tests, 0 failures, 0 errors, 0 skipped**.
`WS-SERVER-ONLY-PASS` and contract/preset checks passed.

This is isolated asynchronous boundary evidence, not actual-host delivery
qualification. No production tick integration or host context injection is
enabled. TypeScript delivery tracking, encoder boundary coverage, authoritative
execution, recovery, persona isolation, and live qualification remain open.

## ABIL-05 isolated TypeScript delivery tracking

Added `companion/src/ability-delivery.ts` and four tests in
`companion/src/test/ability-delivery.test.ts`. The isolated tracker accepts only
validated local-decision bytes. Opaque handles belong to exactly one tracker;
operation UUID and transition keys retain exact bytes for deduplication and
conflict detection. Copies prevent receiver mutation of retained evidence.
Limits are 17 owners, 32 records per owner, 4,096 payload bytes, and a charged
3 MiB budget (payload plus 1,024 bytes per record, not measured heap usage).

Eligibility is checked before submission and on asynchronous completion.
Cancellation invalidates the handle permanently. Unsettled cancelled work
retains capacity until its promise settles; a never-settling promise cannot
permit repeated cancellation/admission to evade the bounds. Expiry, revoked
access, throws, rejected promises, and unknown receipts cannot become confirmed
handoffs through a later completion. No automatic retry exists.

Tests cover owner/tracker binding, pending duplicates, conflicting bytes,
receiver mutation, all count/byte limits, cancellation, exact deadline expiry,
revocation, uncertain completion, invalid payloads, and the final pre-send check.
`npm --prefix companion test` exited 0: **191 compiled tests plus 3 schema/package
tests passed**, zero failures or skips. TypeScript compilation and packed
production-only import verification passed.

Production delivery remains unavailable and this module is not connected to
transport or SDK injection. These synthetic handles do not establish actual
transport authority. Authoritative-result tracking, runtime integration,
encoder boundary coverage, execution, persona isolation, durable recovery, and
live qualification remain incomplete; these tests do not establish acceptance.

## ABIL-05 authoritative-result encoder boundary tests

Added `AbilityResultEncoderBoundaryTest` with four executable tests of the
actual `AbilityResultEmitter`. Test-only reflective construction bypasses private
constructors to inject invalid typed values. Production construction and
publication authority are unchanged.

Coverage:

- Computed encoded lengths of 4,095 and 4,096 bytes reach semantic rejection
  (`INVALID_VALUE`); 4,097 bytes and a much larger string return `SIZE_LIMIT`.
  These resource-ID fixtures are intentionally invalid, not valid maximum-size
  results. Non-ASCII escape expansion also triggers the encoded-byte limit.
- NaN, both infinities, negative health, health above maximum, missing identity,
  missing query ID, missing required facts, and invalid resource text return
  `INVALID_VALUE`. Every failure returns null bytes, not partial JSON or a
  fabricated execution outcome. Later valid encoding still succeeds.
- Zero and the maximum safe integer round-trip exactly for observation time
  and policy revision; negative and unsafe integers fail. Negative float zero
  retains its sign, finite maximum health round-trips, and retry endpoints
  0/30,000 pass while -1/30,001/maximum-safe fail.
- Exactly five damage passes; five plus a minimum subnormal fails without
  rounding or clamping. Nonfinite damage, excess/reversed/empty steps fail.
  Packed-position endpoint coordinates round-trip; unrepresentable coordinates
  are rejected by the typed constructor.

The sealed, fixed-depth typed traversal cannot represent arbitrary nesting;
`DEPTH_LIMIT` is reserved but unreachable in this implementation. These tests
do not claim to execute that disposition or establish authoritative world facts.

Verification:

```sh
./gradlew --offline --no-daemon --console=plain --max-workers=1 -PlocalDevelopment=true test --tests org.worldspeaker.ability.AbilityResultEncoderBoundaryTest
./gradlew --offline --no-daemon --console=plain --max-workers=1 -PlocalDevelopment=true check
```

Both exited 0. Full check: `BUILD SUCCESSFUL in 1m 35s`.
JUnit XML: **580 tests, 0 failures, 0 errors, 0 skipped**; new boundary suite:
**4 passed**. Contract, preset, and remapped server-only verification passed.

Production private delivery remains disabled. Authoritative execution,
production delivery integration, persona-disclosure isolation, durable recovery,
and live qualification remain open. The known blocked persona-disclosure
negative control is not resolved by these encoder checks.

## Persona publication isolation investigation

The previous disclosure negative control demonstrates a real limitation:
`completedPublicText` accepts ordinary text, including a fictional author note.
It is a shape/Unicode gate, not a confidentiality classifier. Exact-string
redaction would not prevent paraphrase or encoded disclosure.

Added `persona-publication-boundary.ts` and connected it to the actual
`handlePlayerRequest` final-delivery callback. Before passing private persona
context to the SDK, the runtime is marked in a weak set. All gameplay final
publication from that runtime is then refused, including later turns with no
persona handoff. There is no reset/declassification method. A code-injected
context authorization callback cannot bypass this publication check.

The existing private-file/SDK-projection regression now requires zero published
answers. Further turns exercise verbatim private prose, paraphrase, base64, and
ordinary text: each is suppressed by the same actual channel delivery boundary.
The text-gate negative control remains as an explicit test of its limitation,
renamed `text-only validation is not a persona non-disclosure boundary`.
No substring classifier or claim of semantic confidentiality was introduced.

Verification: `npm --prefix companion test` exited 0.
**191 compiled tests and 3 schema/package tests passed**, zero failures.
This includes the existing configured-persona startup refusal, normal
non-persona dialogue delivery, and packed production-only import checks.
Output retained at the session temporary path `persona-boundary-test.log`.

This is a fail-closed runtime publication boundary, not useful persona-backed
generation or full CHAR acceptance. It suppresses all replies after exposure,
not just unsafe replies. The mark does not persist across runtime replacement;
shared persisted-session isolation and restart qualification remain unresolved.
Production configured-persona startup therefore remains disabled. Actual-host
private-context handling, authoritative execution, delivery integration,
durable recovery, and live qualification remain release blockers.

## Durable negative session provenance

Added `SessionProvenanceStore` in `companion/src/session-provenance.ts`.
It records only negative provenance (`private`), using a hashed session key
and a fixed versioned marker without storing persona text or conversation
history. Its caller must supply an existing dedicated service-owned 0700
directory. Marker creation is exclusive, mode 0600, and synced before the
directory is synced. Missing records are `unknown`; malformed records,
unsafe modes, symlinks, and replaced directories fail closed. No clean-session
issuance, reset, migration, or declassification API exists.

The offline persona handoff now requires this store and commits the marker
before SDK context construction. A channel request supplied with a provenance
store checks publication eligibility before SDK ingress. Unknown and private
sessions are both refused. This is intentionally a refusal-only adapter:
existing history is not certified clean merely because its marker is absent.

Regression evidence:

- An actual child Node process writes provenance. A second child process loads
  it and reports `["private",false,"unknown"]`.
- A new store and replacement runtime refuse the persisted session before
  context construction or publication.
- Idempotent marking preserves an existing history file byte-for-byte.
- Corrupt/interrupted markers, missing markers, unsafe directory permissions,
  and symlink markers never permit publication.

`npm --prefix companion test` exited 0: **193 compiled tests plus 3
schema/package tests passed**, zero failures. Full output is retained in the
session temporary file `session-provenance-test.log`.

Integration limit: production account startup does not yet configure or require
this provenance store for ordinary non-persona requests. Configured persona
production remains disabled; the offline persona seam requires durable marking.
The checked-store path is restart-safe refusal evidence, not universal
production session enforcement or useful persona-backed behavior. No history
was migrated, removed, or adopted. A production storage/configuration lifecycle
and approved clean-session/migration policy remain necessary before enabling
persona behavior.

## Private-runtime containment for queued context and later turns

`handlePlayerRequest` now rejects a previously private-marked runtime before
host ingress. `handlePlayerAcknowledgement` and `handlePlayerProgress` reject
that runtime before invoking their shared-session queue updater.

The existing actual private-file/SDK-projection test now checks that neither
ACK nor progress reaches its queue callback and that a later request cannot
reach the host ingress callback. Ordinary non-persona dialogue and context
tests continue to pass.

`npm --prefix companion test` exited 0: **194 compiled tests plus 3
schema/package tests passed**, zero failures. Output:
`persona-queued-context-boundary.log` in the session temporary directory.

This closes a fail-closed containment gap in the existing runtime boundary.
It does not establish durable queue-consumption provenance, adopt the
experimental host patch, or enable persona/model-dialogue production behavior.
Host-owned model-dialogue and ACK/progress provenance remains under development
in the separate host checkout.

## Durable preparation failure before SDK access

Extended the actual companion private-file handoff regression to change its
provenance directory to an unsafe mode before the request. The request rejects
with `session provenance directory changed`; explicit counters verify **zero
SDK context builds and zero model dispatches**. The fixture restores permissions
in `finally` and never sends a public answer.

`npm --prefix companion test` exited 0: **194 compiled plus 3 schema/package
tests passed**, zero failures. Evidence: session temporary log
`persona-preparation-failure.log`.

This proves ordering in the existing offline companion handoff only. It does
not replace the asynchronous host-owned generation/revocation capability,
which is being implemented separately, or qualify public model output.

## Exact dispatched-ACK replay evidence

The authenticated transport previously compared only the message ID for a
repeated ACK on the same retained request. It now retains a canonical signature
of the complete typed record: message ID, text, both dispatch timestamps, and
reply audience. Embedded ACKs use the same signature. Identical duplicates
remain inert; conflicting content closes the peer before another context call.

A real authenticated WebSocket regression exercises both standalone and
embedded ACKs, exact duplicate replay, changed text under the same ID, and
exactly one accepted context callback. This is authenticated Java-server
dispatch-report evidence, not proof of player receipt.

`npm --prefix companion test` exited 0: **195 compiled plus 3 schema/package
tests passed**, zero failures. Evidence: `typed-ack-evidence-test.log` in the
session temporary directory. An initial test compile failed on mutation of a
readonly fixture; the test now constructs a separate input frame.

Host-issued public source/typed queue authority remains separate ongoing work.
No production provenance capability was enabled by this transport correction.

## Actual authenticated adapter integration (private-only)

The companion now implements the experimental host authenticated-source adapter,
with immutable per-transport sink selection and exact transport-owned envelope
and server-dispatch-report snapshots. Explicit selection requires externally
provisioned create-only enrollment. Missing capabilities refuse selection;
prepared model output cannot reach public transport delivery.

Real-host integration found and corrected a contract defect: prepared context
must omit `extra` entirely, not merely assign `undefined`. The corrected build
and 57 scoped companion tests passed. The earlier 200-test full suite predates
the cleanup and this correction; it is not a full-suite result for final source.

The controller reviewed the separate
`host-companion-adapter-integration-delivery/README.md` in session temporary
storage. Its current-source integration command passed three tests:

```sh
WORLDSPEAKER_COMPANION_DIST=/Users/jpswaynos/Git/worldspeaker/companion/dist corepack pnpm test src/plugins/runtime/runtime-companion-adapter.test.ts -t 'authenticated transport' --maxWorkers=1
```

Evidence covers actual registered adapter, authenticated WebSocket transport,
handler and buffered dispatcher: two private turns, ACK/progress queue
consumption, zero public callbacks/message frames, and retired/stale authority
refusal without legacy fallback. Existing-history rejection evidence was reused
from the unchanged provisioning path. Host lint, formatting and affected test
types passed.

The offline model seam explicitly invokes the real queue projector; this is
not complete provider-request assembly or live-provider evidence. Installation
approval and enrollment provisioning remain fixtures. Public model publication,
production deployment and full acceptance remain unqualified.

```text
host runtime tree: 0b01dea71e6cf37677e71afbe9e8fa71601e9730
integration test tree: 06d460aaf8317faa2889972b6b2d9e0e37836da5
test patch SHA-256: f45bc23a404b4af64ed3c776e4a1908149fd1d131bbfb22f677e51bff4357854
corrected companion channel.js SHA-256:
7b145af2ac14f9becb0129f5adc6fc5357ea5f9c9550b594cbcaea61e91b472f
```
