# Authenticated exchange development milestone — 2026-12-16

## Scope and source identity

This is a source-development checkpoint, not a supported release, production
deployment or owner acceptance. The demonstration ran in an isolated restored
SMP world with an authenticated Minecraft client and genuine provider inference.
The live SMP remained unchanged.

- `9c5f84a`: current Discord posting-permission checks and corrected integration
  fixture.
- `786e17b`: opt-in exact-value production exchange policy, immutable economic
  revisions, native draft handoff, single-slot planning and durable effects.
  This is the gameplay-tested implementation.
- `795dc1b`: corrected "once per consultation" wording to once per current player
  message and verified later revised drafts cannot revive an earlier tool.
  This change has offline regression evidence, not a subsequent live-model test.

The source checkpoint is the annotated tag
`milestone/authenticated-exchange-2026-12-16`. Its tagged documentation records
the final closeout results separately from the historical observations below.

## Demonstrated gameplay outcome

The production exchange adapter ran on Minecraft 26.3/Fabric in an isolated
online-mode server. A stock OpenClaw 2026.12.4 native channel dispatched to Zeus
using `openai/gpt-6-luna`, medium reasoning and no fallbacks. No test-only grant,
synthetic player, synthetic acceptance or fixture mod supplied exchange authority.
The console prepared the container fixture in the restored world.

Transaction `9df0e020-d202-4663-9833-c67c2c6c2ad9`:

| Observation | Verified result |
| --- | --- |
| Explicit assessment | Player selected a looked-at barrel and consented to inspection |
| Underpayment attempt | Eight iron ingots for one diamond rejected |
| Configured valuation | Iron `1/16`, diamond `1`, in exact diamond-equivalent units |
| Final Minecraft-issued terms | 16 iron ingots from source slot 0 for one diamond in an adjacent separate barrel |
| Collection consent | Actual authenticated `/worldspeaker ask accept exchange <UUID>` |
| World result | 16 iron removed; one diamond delivered; five unrelated dirt preserved |
| Duplicate confirmation | No additional reward or collection |
| Durable recovery state | Saved journal `COMPLETED`, explicit consent, both receipts, zero outstanding obligations |
| Shutdown | Isolated server/gateway exited cleanly; production identity and health unchanged |

The saved journal SHA-256 was:

```text
a896e2a6aa7a7af433b4fd9dc83669cb5d2e5d0e1aada3c44c0a07502ef4a2b4
```

Player-visible final terms appeared at 17:24:39, confirmation was submitted at
17:24:47.997698 and completion appeared at 17:24:59 in the client's local time.
These are one fixture run with second-resolution rendered-chat timestamps, not
a latency distribution. Earlier negotiations produced acknowledgements, waiting
notices, a rejected draft and two unproductive revisions. Those failures are
retained rather than excluded from the evidence. No performance SLA is accepted.

## Previously retained regression evidence

| Suite | Revision scope | Passed | Failed/skipped |
| --- | --- | ---: | --- |
| Java | `786e17b` | 757 | 0 / 0 |
| Economy | `786e17b` | 120 | 0 / 0 |
| Companion TypeScript | `786e17b` | 219 | 0 / 0 |
| Companion archive | `786e17b` | 4 | 0 / 0 |
| Native companion | `786e17b` | 15 | 0 / 0 |
| Server-only compatibility | `786e17b` | 33 | 0 / 0 |
| Native companion after wording fix | `795dc1b` | 16 | 0 / 0 |

The combined historical baseline is 1,149 (not the earlier plan's arithmetic
error of 1,049). Historical counts are not themselves a fresh integrated run.

Gameplay-tested packages:

| Package | SHA-256 |
| --- | --- |
| Server-only JAR | `49d7c423f39ab86bec8bc1e291104a53d608ad7e68c4d9274945d750da19ba88` |
| Native companion | `cf394abf8eacb0240b3709ba2e99d9361eeddaff793bc78271e6eaf6b8a16c7a` |

The companion wording fix changes subsequent package bytes. These old hashes
identify demonstrated artifacts; they are not the final milestone build hashes.

## Fresh closeout verification

A fresh full clone passed the following checks using the pinned Node/npm and
Temurin/Gradle tools on macOS ARM64. Java was rerun by the toolchain regression;
the final JUnit XML contains 757 tests, no failures, no errors and no skips.
The code and tooling verification revision is `b770eaf`; the tagged source adds
this result documentation. Minecraft, companion and economic runtime source is
unchanged from `795dc1b`.

| Check | Fresh result |
| --- | --- |
| Java and Gradle `check` | 757 passed, zero failed/error/skipped; load-harness assembly passed |
| Economy | 120 passed, zero failed/skipped |
| Companion TypeScript | 219 passed; typecheck passed |
| Companion archive | 4 passed |
| Native companion | 16 passed |
| Server-only regression | 33 passed, zero failed/skipped |
| Wider tools/compatibility/ability/dialogue/preset sweep | 187 passed, zero failed; one deliberate wrong-JDK-only probe skipped on the exact pinned JDK |
| Packaged Discord integration | Open and restricted synthetic command paths passed without agent dispatch |
| Independent Fabric build | Companion source absent; production-mode server-only JAR passed |
| Independent native build | Java source absent; package allowlist passed; installed in a clean stock OpenClaw 2026.12.4 prefix and imported successfully |
| Saved gameplay journal | Reopened with the final standalone JAR; completed exact terms, explicit consent, both receipts, no outstanding obligation |

The wider tooling sweep includes the same 33 server-only tests; do not add
them twice to claim unique coverage. The deliberately skipped probe requires
a genuinely different JDK, which was not installed. No test was disabled to
obtain a pass.

Full and separated-source builds produced identical bytes:

| Final package | SHA-256 |
| --- | --- |
| Server-only JAR | `49d7c423f39ab86bec8bc1e291104a53d608ad7e68c4d9274945d750da19ba88` |
| Native companion | `4b1c5a7c9b25d13e8238ce891e5555390dbad263db97665c5872aecb681304df` |

The final JAR contains 495 classes and 518 entries. Its generated
`LOCAL_DEVELOPMENT_ALLOWED` constant is the string `false`. Rebuild the JAR
after toolchain tests, which deliberately generate development metadata.

Failed clean-checkout attempts remain in the evidence. The first lacked the
compiled companion fixtures (64 Java failures, six skips); correcting the
documented build order cleared all of them. The wider sweep then reproduced
ten failures involving ignored historical reports, absent wrapper dependencies
and stale documentation assertions. Tracked public historical summaries,
correct fixture inputs and explicit pinned-Gradle selection repaired those
reproductions without changing game code or weakening release enforcement.

## Evidence and recovery

Restricted engineering-host evidence is indexed by
`worldspeaker-verification/milestones/authenticated-exchange-2026-12-16/README.md`.
It includes original baseline preservation, source bundles, regression logs and
JUnit XML, authenticated client/server evidence, the completed journal, the
independent journal check, failure reproductions, final packages, cleanup
inventory and SHA-256 checksums. Raw player data, deployment credentials, host
configuration, private catalogue state and infrastructure addresses are not
published in this repository.

The original complete-history recovery bundle through `795dc1b` has SHA-256:

```text
7440e8d2e3b2deaa33868f852639f5d5ee9e83e2012b530aa2aad975bce7fe5f
```

Closeout independently restored that bundle and checked Git object integrity.
The final source bundle additionally contains the integrated milestone tag.

## Qualification limits

The early working path does not establish complete valuation/progression
coverage, mixed or multi-slot transactions, explicit destination usability,
policy-change recovery, real human Discord administration, multiplayer privacy,
memory isolation on the actual host, genuine audio, production latency,
distribution approval or live SMP acceptance.

The original draft wording confused Zeus about later revisions, and Zeus lacked
the inspected-container context. The former has a wording and offline regression
repair; both need genuine inference verification. Existing restored-world
recovery drills are scoped evidence and must not be presented as qualification
of every new production-policy path.

Production deployment is deferred. Both existing sandboxes and historical
customized OpenClaw recovery are deliberately preserved. See
[next iteration](../NEXT-ITERATION.md) for the complete development handover.
