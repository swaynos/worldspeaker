# Pinned-host session enrollment audit

Scope: installed OpenClaw 2026.10.8. This audit does not qualify clean-session
enrollment or authorize migration. Existing history must remain untouched.

## Observed interfaces

- `dist/plugin-sdk/session-catalog.d.ts`, lines 40–61: `ifAbsent` is an option
  for **upstream-link writes**. It does not prove creation of an empty transcript.
- `dist/agent-harness-session-runtime-DKfYpdWO.mjs`, lines 869–965:
  `createNativeSessionInitializationOwner().prepare()` consumes an existing
  initialization authority. It coordinates bindings, upstream links, and
  rollback. Calling it is not itself proof of fresh channel-session creation.
- `dist/config-contracts-DhkndZxE.d.ts`, lines 33367–33387:
  `newlyCreatedSessionId` is an input to reply initialization, alongside
  `expectedExistingSessionId` and `requestedSessionId`. A plugin-written value
  is not a host-issued creation receipt.
- `dist/sessions-create-BDL0FNwU.mjs`, lines 485–490 and 718–743:
  the gateway `sessions.create` implementation handles existing targets and
  a `created.resetExisting` disposition. Its success response contains
  `ok`, `key`, `sessionId`, `entry`, and other fields, but does not expose that
  disposition as a create-only receipt. The handler emits reason `new` for
  reset-existing and `create` otherwise.

These findings invalidate using a generic successful `sessions.create`
response as proof that no existing history was adopted or reset. No gateway
creation request was sent during the audit.

## Required host contract before enrollment

A usable admission boundary must atomically refuse an existing session key,
avoid reset/import/fork of prior history, and return host-bound evidence for
the exact agent, canonical session key, session ID, and creation generation.
Publication must check that binding again after restart. A missing,
ambiguous, stale, or unverifiable receipt must not enroll a clean session.
Private exposure must revoke publication before context can be persisted.

The investigated interfaces do not establish this contract for the current
Worldspeaker channel integration. This is an integration blocker, not proof
that no other host interface could satisfy it. An additional supported host
adapter or host change must be qualified before clean enrollment is enabled.

## Regression

`session-provenance.test.ts` checks that clean-looking marker text,
gateway-shaped success JSON, and caller-supplied `newlyCreatedSessionId`
claims are rejected after reopening the store. Invalid records are not
rewritten or adopted. Missing provenance remains non-authoritative.

Production persona remains disabled. Mandatory production provenance and
trusted clean enrollment are not implemented by this audit.

## Follow-up: remaining admission paths

The following additional installed interfaces and implementations were inspected:

| Path | Evidence | Why it is insufficient as an enrollment adapter |
| --- | --- | --- |
| `plugin-sdk/conversation-runtime.d.ts` | Exports `recordInboundSession`, binding resolution, and binding readiness helpers | Metadata/binding APIs do not declare create-only transcript admission or a durable creation receipt. |
| `config-contracts-DhkndZxE.d.ts:20160` | `recordInboundSession` returns `Promise<void>` | No returned evidence identifies a newly committed session generation. |
| `config-contracts-DhkndZxE.d.ts:9914–9918` | `session_start` event has `sessionId`, optional `sessionKey`, optional `resumedFrom` | Absence of `resumedFrom` is not an atomic nonexistence check or restart-verifiable receipt. Do not enroll from this event alone. |
| `sessions-create-BDL0FNwU.mjs:593–651` | Gateway creation forwards parent, fork, reset, and lifecycle options; it does not forward a create-only flag or trusted `initialEntry` | A caller cannot turn this handler into exclusive creation by omitting fork parameters. |
| `session-create-service-BliaPkeF.mjs:845–869` | Internal callback rejects `initialEntry` with an existing entry; computes `createdNewEntry` from its snapshot | Useful implementation starting point, but not a public receipt or sufficient evidence of a commit-time exclusion constraint. |
| `session-accessor.entry-mutation-B6ruXlXa.mjs:1224–1297` | Reads a creation snapshot, then invokes the asynchronous creation callback | A plugin-side preflight absence check cannot substitute for storage-side exclusion at commit. |
| `session-accessor.entry-mutation-B6ruXlXa.mjs:1357–1418` | Native path applies lifecycle upserts; worker path calls `applySessionEntryCreationReplacement` | The visible paths are replacement-capable. An adapter must not assume an insert-only guarantee from the function name. |

Searches of installed public SDK declarations found no declaration of
`createSessionEntryWithTranscript` or the internal `initialEntry` parameter.
No undocumented hashed module was imported to mutate host storage. The audit
does not claim to prove the absence of every possible host facility; it finds
no supported adapter satisfying this contract in the inspected channel,
catalog, native-initialization, gateway-creation, and session-hook paths.

## Precise host change required

The names below are **proposed**, not existing pinned-host APIs.

### 1. Public channel admission API

Expose `session.admitCreateOnly` and `session.verifyEnrollment` through a
versioned public SDK surface available to the channel runtime. Bind invocation
to the installed plugin identity and authorized agent; do not accept caller
booleans such as `historyEmpty` or `newlyCreated`.

Creation inputs:

- exact agent ID and requested session key;
- channel/account and Worldspeaker binding digest;
- bounded idempotency key;
- no parent, fork, import, reset, successor, transcript seed, or initial turn.

Canonicalize once using host routing rules. Reject routing aliases that resolve
to an existing session, including legacy keys. Return a typed existing-session
conflict without modifying its metadata, transcript, ownership, or links.

### 2. Atomic storage enforcement

Carry a create-only condition through `createGatewaySession`, the entry
creation callback, and both native and worker commit paths. At the final
transaction, require absence of the canonical key and its legacy aliases,
and require a newly allocated session identity with no attached prior
transcript. Use insertion/nonexistence constraints, not an upsert after a
preflight read. A concurrent ordinary creator, reset, or importer must not
turn this operation into adoption.

Commit the empty session and its provenance row in the same transaction.
Do not start a model turn, import memory, invoke persona-bearing hooks, or
publish a successful receipt before commit. If host initialization necessarily
loads inherited prompt/history data, this API must refuse clean enrollment
until that path is isolated too.

### 3. Host-issued durable evidence

Persist and return an enrollment identifier bound to:

- host store identity and provenance schema version;
- plugin/channel/account owner and binding digest;
- canonical session key, agent ID, session ID, and creation generation;
- create-only disposition, with no imported/forked predecessor.

Prefer an opaque receipt verified against host storage rather than plugin-
asserted JSON. `verifyEnrollment` must reread the host-owned provenance and
current session binding after restart. Replacement, reset, imported lineage,
store replacement, owner mismatch, or missing provenance invalidates it.
The caller cannot recreate validity by rewriting the local negative journal.

### 4. Crash, retry, and private-context rules

Persist the idempotency association in the creation transaction. A retry may
return the same receipt only for identical inputs and the same still-valid
generation; it must never adopt an unrelated existing session. A crash after
commit but before response must be recoverable by that association. A crash
before commit leaves no clean session or receipt.

Private-context exposure must durably revoke clean provenance before the host
can persist or use that context. Publication checks must be tied to the current
enrollment generation, not merely a cached clean bit. Worldspeaker must keep
persona production disabled until this host ordering is qualified.

### 5. Required host and integrated regression matrix

1. Existing canonical key, legacy alias, populated transcript, and empty but
   pre-existing session: conflict; before/after storage evidence unchanged.
2. Two create-only writers: exactly one creation; the loser cannot obtain
   another owner's receipt.
3. Create-only versus ordinary create/reset/import: no adoption or overwrite.
4. Forged receipt, mismatched binding, changed generation/store, and missing
   provenance: verification fails before context construction or publication.
5. Process termination before commit, after commit, and before response:
   idempotent recovery never invents clean evidence.
6. Restart with a valid receipt: retain the exact committed binding; restart
   after private exposure or reset: refuse it.
7. Missing/unreadable provenance storage: account readiness remains false;
   no listener reports ready and no request reaches model dispatch.
8. Existing history stays byte-for-byte unchanged; no migration or deletion is
   implicit in enrollment.

After host support passes these tests, Worldspeaker can require store readiness
at production startup and attach verified enrollment to every request. Until
then, adding a local clean marker would bypass the missing host guarantee.

## Follow-up verification output

A read-only local Python probe checked the cited declaration/implementation
strings, package version, and all top-level public SDK declaration files:

```text
HOST_VERSION 2026.10.8
SOURCE_EVIDENCE_PASS dist/config-contracts-DhkndZxE.d.ts
SOURCE_EVIDENCE_PASS dist/session-create-service-BliaPkeF.mjs
SOURCE_EVIDENCE_PASS dist/session-accessor.entry-mutation-B6ruXlXa.mjs
SOURCE_EVIDENCE_PASS dist/sessions-create-BDL0FNwU.mjs
PUBLIC_DECLARATIONS_SCANNED 151
CREATE_SESSION_ENTRY_DECLARATIONS []
```

Implementation evidence SHA-256:

- create service: `de63d2885aae96825f8b1fd8fa305fd47583a3e6666ac9b84e412f691272dc9a`
- entry mutation: `92e2eeee3e13e2c27c99ad70b24ecc5e710edff6444e5b610c6aa6dbc474f419`
- gateway handler: `de4c913971275a4b341f3498291111a580e50307c950eb1d2af22d84a61e1073`

This verifies the audit's source observations, not atomic runtime behavior.
No production code, installed dependency, host database, or history was changed
by this follow-up. The host-change regression matrix above remains unexecuted.

## Isolated implementation review checkpoint

An isolated upstream checkout at `v2026.10.8`, commit
`dc2523e5a5c7a309517fd7fa834add938231d526`, now contains an uncommitted host
implementation under review. It is not installed in Worldspeaker.

Direct diff inspection identified these remaining qualification issues:

- `server.sessions.create-only.test.ts` exercises ordinary create-only races
  through RPC, but its receipt/reopen cases initially called internal creation
  and verification helpers. Public installed-plugin/Gateway receipt composition
  needs its own evidence.
- `runtime-session-enrollment.ts` initially allowed revocation to return without
  establishing that the supplied generation/session matched a durable receipt.
  Awaiting such a return must not authorize private-context exposure.
- The new schema revokes receipts on every transcript insertion and node/window
  update. This is conservative empty-bootstrap evidence, not reusable clean
  provenance after ordinary public dialogue. Mandatory production admission
  cannot treat it as that stronger capability.

These findings were returned to the implementation owner for correction and
explicit regression coverage. Final test outputs and resulting changes are
pending review. Existing reported test passes are not full host qualification;
production provenance integration remains deferred.

### Independent verification checkpoint

Reviewed the subsequent `server.sessions.enrollment-plugin.test.ts` source:
it loads a fixture plugin through the real loader, exposes owner-scoped
admin RPCs, races enrollment, stops/restarts the Gateway, recovers the exact
receipt, rejects mismatched receipt/generation/session revocation, and verifies
that `chat.inject` invalidates empty-bootstrap provenance. The runtime module
is bridged into the Vitest module graph; this is an isolated Gateway regression,
not installed production-host qualification.

Read the completed `host-create-boundaries-7.log`: the scoped SDK suite reports
one passing test; actual child-process termination tests report three passing
cases (before commit, after commit, and before response). The runner reports
`passed 2 Vitest shards in 196.36s`. This log predates the final review fixes
and is scoped evidence, not a final integrated-head test result.

Read `host-create-test-types-8.log`:

```text
[tsgo:gateway-server] passed in 74.4s
[tsgo:plugins-platform] passed in 63.7s
[tsgo:agents-sessions] passed in 50.0s
```

The inspected build-log snapshot did not contain a completion summary. Build
success and final current-head Gateway test results still require the
implementation owner's completed report. No production integration is approved
by these partial checks.

### Completed isolated host build

The implementation owner has now delivered the completed build and artifact
checks; the controller reviewed the delivery README and its exact commands.

- `corepack pnpm build`: exit 0; reported phase total **3m 5.3s**.
- Built-runtime probe: exit 0. `admitCreateOnly`, `verifyEnrollment`, and
  `revokeEnrollment` load from the emitted runtime and reject unscoped calls.
  Public declarations include all three methods.
- Current-source public-Gateway receipt/restart regression: **1 passed**.
- Current-source scoped SDK/revocation regression: **1 passed**.
- Core and all three changed-test type graphs: passed.
- Patch application against the pinned base and source-tree correspondence:
  verified using a separate index; no commit or production install.

Deliverables are in the session temporary directory
`host-create-only-delivery/`: `host-create-only.patch`, `source-identity.json`,
`runtime-artifacts.json`, `SHA256SUMS`, and a README with exact commands.

```text
base commit: dc2523e5a5c7a309517fd7fa834add938231d526
patched tree: c4b0b5b111ed89240dcfb60abc80fb3ae3f7bec6
patch SHA-256: c52283772af0789192e5b14e5f152b9e78a1628e15ab9c5833b63276559ea91d
built enrollment implementation SHA-256:
00398f84c742e27353c8de990a65218aa7813288851ec72187e600f10367c0ec
```

The artifact probe checks emitted exposure and scope refusal; the Gateway
regression uses the source runtime factory. It does not qualify a deployed
built Gateway. Empty-bootstrap receipts still revoke on public writes and
are not reusable clean-dialogue provenance or publication leases. Production
integration, host-wide private-context ordering, and full acceptance remain open.

## Public-dialogue lifecycle integration inventory

The next isolated host increment must cover more than `chat.inject`. Current
Worldspeaker has these distinct shared-session boundaries:

| Boundary | Current owner/call site | Required provenance behavior |
| --- | --- | --- |
| Player context and model dispatch | `companion/src/channel.ts`, `handlePlayerRequest` → `inbound.buildContext` → `reply.dispatchReplyWithBufferedBlockDispatcher` | Bind the admitted public turn to the exact current session generation; no clean classification based solely on caller text or a boolean. |
| Private persona projection | Same handler, `supplemental.groupSystemPrompt` | Durable revocation must complete before SDK context construction can expose private text. Failed revocation prevents that callback. |
| Acknowledgement injection | `handlePlayerAcknowledgement` → `context-update.ts` → `api.session.workflow.enqueueNextTurnInjection` | Retain generation/owner authority across queuing and consumption; cached or queued context cannot inherit a later enrollment. |
| Progress injection | `handlePlayerProgress`, same workflow injection API | Apply the same checks; do not leave this parallel context ingress unchecked. |
| Visible publication | `handlePlayerRequest` dispatcher callback → synchronous transport-owned `sendFinal` closure | A point-in-time verification before an awaited operation is insufficient. The host must order publication against private exposure/revocation and reject stale completions. |
| Route selection | `resolvePlayerRoute` | Keep exact agent/account/binding-derived shared-game routing; enrollment must not create an alias to old or private history. |

The host worker received this inventory. No Worldspeaker startup gate or
production behavior was changed. Public-write preservation, queued-context
authority, revocation/publication ordering, and restart tests are pending the
new host implementation; the earlier empty-bootstrap passes do not prove them.

### Independent v2 ordering review

Reviewed the in-progress v2 source without modifying the worker's checkout:

- `session-enrollment-public-ingress.ts` admits only a current external
  WebSocket operator-admin request and reserves its exact message in storage.
- `session-enrollment-public-write.ts` checks exact captured text, session,
  generation, receipt, token, and the host's `gateway-injected` record shape
  inside the transcript transaction. It is not a general model-output permit.
- `buildPrivateContext` awaits exact durable revocation before invoking the SDK
  context builder. Revocation refuses while publication remains unsettled.
- The Gateway regression pauses after real reservation/transcript commit,
  checks zero private supplemental-context reads, refuses an unqualified write,
  then releases publication. It also checks receipt survival after a qualified
  relay and refusal after private exposure across Gateway stop/start.

The controller requested an additional process-death regression with a retained
publication reservation: restart must not silently release it or replay work.
The existing crash suite inspected at this checkpoint only covered creation
commit/response boundaries. Core typecheck is reported passed; the final v2
build, complete regression set, and artifact delivery are still pending.

This increment is an authenticated literal-text relay, not qualification of
Worldspeaker model dialogue, acknowledgement/progress injection, or production
persona behavior. Production integration remains deferred.

### Additional v2 mutable-input review

Before the worker's final route fix landed, the controller identified a second
related issue in `runtime-session-enrollment.ts`: `capture(request)` checked
plugin ownership of `request.channel` before asynchronous target resolution,
then reread the caller-owned channel/account/binding fields afterward.
The live-authority closure also referenced the original mutable request.
Admission, verification, and revocation read additional receipt/idempotency
fields after awaiting capture.

Requested correction: copy and validate authority-bearing scalar fields before
the first await, keep subsequent checks bound to that owned snapshot, and test
caller mutation across the asynchronous boundary. Private supplemental content
must still remain unread until durable revocation completes; indiscriminately
cloning the complete private-context input would violate that ordering.

This is a source-review finding, not a claimed exploit test or completed fix.
Final v2 qualification is pending the worker's correction, regression results,
and a build/artifact check of that corrected source.

### Completed corrected v2 delivery

The controller reviewed `host-enrollment-v2-delivery/README.md` after the worker
completed the final build. All 42 source hashes match the controller's
independent snapshot.

```text
tested tree: ed31f7d693174d1e1a5e21dbd9fcfc0fd0d197ca
patch SHA-256: e2f68bcf521109306c1d931a20963a7053e9b8bd4e78f3e9b85d25a6e3d9ca0e
controller manifest: 2eefd43a3378d64b55449ca904f4c830630b09f2655faf246574ec0f233dcad5
```

Final-source evidence recorded in that delivery:

- SDK and child-process SIGKILL regressions: **5 passed**.
- Real-loader/WebSocket Gateway regression: **1 passed**.
- Core types, three affected test-type graphs, lint, formatting, diff checks:
  passed.
- `corepack pnpm build`: exit 0, **3m 24.1s** reported build phases.
- Emitted-artifact probe: exit 0; four runtime methods load and reject unscoped
  invocation. Declarations and emitted relay guards match the packaged source.
- Patch replay and separate-index source-tree verification: passed.

The separate v1 delivery is unchanged. V2 is a complete patch against the
pinned base, not a production install. Its artifact probe is not a second
built-distribution Gateway test. The SIGKILL reservation case covers death after
reservation commit and before transcript append; it does not cover every
post-append/socket-delivery crash point.

Qualification remains limited to the admin-authenticated literal relay.
Model-generated dialogue, Worldspeaker request/ACK/progress flows, legacy
context builders, and arbitrary plugin publication remain unqualified.
Stranded reservations remain fail-closed without reconciliation. These limits
prevent claiming full durable recovery, persona acceptance, or release readiness.

## Public publication handoff review

The actual companion authenticated adapter currently denies public model output.
Inspection of `companion/src/transport.ts` establishes these constraints for the
next isolated host increment:

- `sendAnswer` refuses authenticated-source transports before sending anything.
  The ordinary path requires the retained request to remain live and validates
  text before constructing the exact request/invocation/audience frame.
- `sendTextForTarget` always refuses; it is not an alternative publication path.
- `send` returns true after calling `WebSocket.send`, before its asynchronous
  callback completes. A returned message ID proves local enqueue, not callback
  success or player receipt. Callback failure retires the peer.
- Successful ordinary enqueue removes the retained request/deadline/ability
  context. A future host permit must not revive that request or authorize a
  second output.

The host implementation owner received these findings. Closed provider-request
assembly and publication authority are being developed separately; this review
does not authorize bypassing the authenticated-output guard. Verification must
distinguish provider payload construction, local transport handoff, and actual
player delivery, including ambiguous outcomes after interruption.
