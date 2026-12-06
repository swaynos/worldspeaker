# Next iteration: finish ability accounting verification

Historical ability-accounting checkpoint: 2026-11-02; candidate status updated
2026-12-05. This is an execution handoff, not release approval.

**Target update (2026-12-05):** Minecraft now targets the **latest stable Java
Edition release**, excluding snapshots, pre-releases, and release candidates;
see the [current release check](../README.md#status). The selected candidate is
26.3 / Java 25, with Temurin 25.0.5.1+2-LTS, Fabric Loader 0.20.1, Fabric API
0.169.0+26.3, Gradle 9.8.2, Loom 1.19.7, and the official namespace (`jar` task).
The source port passed development build and live dialogue smoke checks on
2026-12-05. The current candidate remains **UNQUALIFIED**. The old 1.21.1 FAIL
decision and the November test results below are historical evidence, not
qualification of the port.

The December development checks passed Gradle `check`, 581 Java tests, 220
companion tests, the 390-class server-only verifier, and packaging-boundary
checks after five Gradle execution sites migrated to `ExecOperations`.
Candidate/release assembly success and formal pinned-Linux qualification are
not established.

An authorized online-mode server accepted an authenticated vanilla 26.3 client.
A `/worldspeaker ask` received an actual LAN-provider answer at 26.7 seconds;
a natural follow-up recalled that answer at 26.9 seconds. Both prompts used
`/no_think` and requested brief answers. These individual smoke observations do
not establish general latency or conversation qualification. An earlier ordinary
request timed out with the safe notice, and its late result was not displayed.

The live integration depends on an **experimental repaired OpenClaw build**,
not stock OpenClaw. Its separate expired-supplemental-report repair was observed
live after more than 60 seconds: the host logged omission of one ACK and two
progress reports, and the next genuine provider reply succeeded. Actual-host
qualification and workspace/bootstrap/memory isolation remain open; operational
access details stay outside this repository. Persona use remains **INACTIVE /
BLOCKED**, and both abilities remain unavailable.

## Starting position

- Nineteen of 49 stories have had stakeholder review. That is review coverage,
  not a claim that 19 stories meet live acceptance.
- All 24 escaped defects in [the defect ledger](../TEMP-R01-BUGS.md) have scoped
  offline fix verification. Open QA findings are separate from escaped defects.
- ABIL-04 accounting code and its repairs are present. Do not rebuild them from
  scratch. Final combined QA and stakeholder review are still pending.
- Both abilities remain **UNIMPLEMENTED / UNQUALIFIED / UNAVAILABLE**. Keep
  `toolsAllow: []`, empty available features, and deny-only execution.
- CHAR-02 private persona use remains **INACTIVE / BLOCKED**.
- No story has final runtime acceptance. Existing work remains uncommitted.

Use [the specification](specification.md) and the entire
[ability contract](ability-contract.md) as requirements. Use each QA report for
current finding dispositions; old build counts and ledger introductions are
historical snapshots, not the current acceptance decision.

## 1. Finish ABIL-04 with the original QA agent

Read these before any edit or test:

- [ABIL-04 plan](r01/plans/ABIL-04.md)
- [Recovery/build checkpoint](r01/build/ABIL-04.md)
- [Latest QA report](r01/qa/ABIL-04.md)
- Fix records `docs/r01/fixes/R01-ABIL-04-QA-001.md` through `005.md`

Resume the original QA session using the private operational handoff. Do not
silently replace the original QA agent or start a second build/test process
after an uncertain interruption.

Historical independent checkpoint (2026-11-02):

| Check | Verified scope |
| --- | --- |
| Subprocess helper | 10/10 tests |
| Toolchain guard | 5/5 tests; nested Java test run 545/545 |
| Server-only verifier tests | 26/26 tests |
| ACK/outage lifecycle regression | Five separate passing repetitions |
| Focused Java regression suite | 74/74 tests |

These historical checks are separate from the December development `check` and
companion results above. Neither checkpoint establishes completion of the full
serial tooling run or the remaining ABIL-04 QA matrix. The historical attempt
to resume those gates failed at the agent backend; that attempt produced no
project test result.

### Remaining QA work

- [ ] Run the complete gates below, sequentially, with actual exit codes.
- [ ] Exercise the remaining owner-level shared-limit matrix: different grants,
  aliases, visual/damage mode, fresh query IDs, connections and sessions must not
  reset requester/target/character limits or invocation consumption.
- [ ] Check cancellation/revocation versus start, charged failures, unknown task
  liveness, unknown outcomes beyond cooldown, and rejection without partial holds.
- [ ] Confirm the normal private issuer performs a transient accounting hold and
  release, without charges, world work, result publication or an execution permit.
- [ ] Retain failed child logs and JUnit XML before reruns. Record untested cases
  explicitly. Do not waive an earlier failure because a later run passes.
- [ ] Have the original QA agent record per-finding dispositions and decide
  whether the offline scope is clear for stakeholder review.

Run the next fresh stakeholder review only after code defects clear. Log new
escapes in `TEMP-R01-BUGS.md`, with expected behavior, observed behavior and exact
reproduction steps. Give each defect a fresh builder and return its fix to the
same original QA agent. Keep runtime acceptance separate from offline clearance.

## 2. Build ABIL-05 after the ABIL-04 handoff

Use [the existing ABIL-05 plan](r01/plans/ABIL-05.md); refresh its stale dependency
and temporary-runtime notes before implementation. Do not repeat completed work.

Deliver bounded Java result encoding, exact Java/TypeScript byte parity, closed
local decisions and fail-closed delivery eligibility. Keep these concepts separate:

1. A local parse/policy/limit decision.
2. An authoritative query result or action outcome.
3. A delivery attempt, handoff, or uncertain delivery.

Do not manufacture authoritative UUIDs from configured ASCII binding IDs. Do not
emit success from typed validation, reservation or submission alone. Keep private
results out of shared gameplay history and keep production result delivery
unavailable until its identity, WORLD/STATE and supported SDK isolation prerequisites
are satisfied. Complete the story's builder, QA, repair and stakeholder cycle.

## 3. Prepare WORLD-01, then continue the catalogue

Use [the existing WORLD-01 plan](r01/plans/WORLD-01.md). Reconcile its older
active-builder instructions with the actual completed ABIL-04/05 interfaces.

Before authoritative publication, record decisions for:

- Stable server/world-instance/character UUID mapping, including restore,
  migration, conflict and mapping-loss behavior.
- The v1 `holdingItem` projection. The current contract has one identifier and
  uses `minecraft:air` for empty; do not silently add off-hand or null fields.
- A supported, qualified request-scoped private result path in OpenClaw. The
  current shared group history and targeted player chat do not prove isolation.

Implement bounded current-state reads behind the trusted owner/provider boundary;
never load chunks, scan inventory or expose protected facts through shared context
as a workaround. Keep activation blocked while required prerequisites are absent.

Then continue WORLD-02–04, CHAT-01–04, INT-01–04, STATE-01–05, OPS-01–05 and
DIST-01–04. Check dependency order against the specification before each story.
Existing code that touches a later story is not that story's completed review.

## 4. Keep these gates open

| Gate | Required treatment |
| --- | --- |
| RESP-04 QA-005 | Historical fairness failure; cause unknown. Withhold stakeholder review until genuinely resolved. |
| ABIL-03 QA-002 | Historical diagnostic/lifecycle failures; cause unknown. Withhold stakeholder review. |
| CHAR-02 | No qualified private-guidance publication control. Do not activate persona use. |
| WORLD/STATE | No qualified ability execution, durable action accounting, recovery or authoritative result production. |
| Actual-host privacy | Development dialogue smoke passed with an experimental repaired host, not stock OpenClaw; formal host qualification remains open. Verify workspace/bootstrap/memory separation and private result access; prompts and sentinel tests are not guarantees. |
| Live qualification | Host access authorization is not qualification. Minecraft/EULA, clients/accounts, providers/budget and human tests remain subject to their explicit operational authorization scopes on the pinned platform. |

No retry may silently weaken these boundaries, enable a tool, invent a provider,
refund unknown effects, replay uncertain work or label blocked evidence passed.

## Verification procedure

Use the exact Node 24.22.1 / npm 11.19.1 and Java 25 / Temurin 25.0.5.1+2-LTS
versions selected in the deployment manifest. Provision verified runtimes
privately and set `NODE_BIN` and `JAVA_HOME` to their local installation
directories; do not publish those paths here or use version shims.

From the repository root, run each command separately and in order:

```sh
: "${NODE_BIN:?Set the verified Node bin directory privately}"
: "${JAVA_HOME:?Set the verified JDK home privately}"
JAVA_DEV="$JAVA_HOME"
env PATH="$NODE_BIN:$JAVA_DEV/bin:$PATH" JAVA_HOME="$JAVA_DEV" node --version
env PATH="$NODE_BIN:$JAVA_DEV/bin:$PATH" JAVA_HOME="$JAVA_DEV" npm --version
env PATH="$NODE_BIN:$JAVA_DEV/bin:$PATH" JAVA_HOME="$JAVA_DEV" java -version
env PATH="$NODE_BIN:$JAVA_DEV/bin:$PATH" JAVA_HOME="$JAVA_DEV" ./gradlew --offline --no-daemon --console=plain --max-workers=1 -PlocalDevelopment=true --rerun-tasks check compatLoadHarnessJar
env PATH="$NODE_BIN:$JAVA_DEV/bin:$PATH" JAVA_HOME="$JAVA_DEV" npm --prefix companion run typecheck
env PATH="$NODE_BIN:$JAVA_DEV/bin:$PATH" JAVA_HOME="$JAVA_DEV" npm --prefix companion test
env PATH="$NODE_BIN:$JAVA_DEV/bin:$PATH" JAVA_HOME="$JAVA_DEV" node --test --test-concurrency=1 tools/abilities/*.test.mjs tools/compat/*.test.mjs tools/dialogue/*.test.mjs tools/presets/*.test.mjs
git diff --check
```

For agent tools, environment changes do not persist between shell calls: set the
variables and apply the prefix in each invocation. Run no Gradle checks concurrently;
some Node tooling launches Gradle itself. Allow a finite adequate outer budget,
capture private bounded logs and the actual root exit status, and preserve failure
evidence. A `BUILD SUCCESSFUL` line without a completed process is not a full gate.
If interrupted, inspect ownership and existing results before retrying. Do not kill
unrelated processes or automatically replay uncertain non-idempotent actions.

The historical macOS/Temurin 21.0.3 results above remain local development evidence
for the old baseline only. New local-development results do not qualify the
current Linux x86-64 / Temurin 25.0.5.1+2-LTS candidate or authorize deployment.

## Iteration workflow and handoff

- Fresh planner: GPT-6.1 Sol, high. Fresh builder and original QA: GPT-6 Luna, max.
- Fresh builder for each defect; reuse that story's original QA for its fix.
- Fresh stakeholder reviewer: GPT-6.1 Sol, default, after offline code clearance.
- Use short bounded work units and checkpoint completed work before long runs.
- Update [the status record](r01/STATUS.md), the owning QA/build reports and the
  escaped-defect ledger without erasing original failures or scope limits.
- Preserve user work. This handoff grants no staging, commits, release publication
  or additional live access; existing experimental host authorization remains
  scoped operationally. Do not change `.gitignore` or force-add ignored reports.
- Exit this iteration with an honest ABIL-04 disposition and an explicit ABIL-05
  handoff, or a precise retained blocker. Do not call the overall product complete.
