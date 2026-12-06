# Worldspeaker

A server-only Minecraft mod that brings customizable AI characters to your
world, powered by OpenClaw. Players interact in-game while admins manage
agents behind the scenes—no client installation required.

## Status

**Minecraft target: the latest stable Minecraft Java Edition release**, not
1.21.1. As of 2026-12-05, Mojang lists **26.3** as the latest stable release
in its [official version manifest](https://launchermeta.mojang.com/mc/game/version_manifest_v2.json).
Snapshots, pre-releases, and release candidates are excluded. The current
deployment manifest selects 26.3; its source port has passed development build
and live dialogue smoke checks. Formal qualification remains outstanding.

For the current development handoff, see [next iteration](docs/NEXT-ITERATION.md).
It records the ABIL-04 resume point, remaining verification and activation blockers.

**Current candidate: UNQUALIFIED; development build and live smoke verified.** The selected
candidate is Minecraft Java **26.3**, Fabric Loader **0.20.1**, Fabric API
**0.169.0+26.3**, Java **25** / Temurin **25.0.5.1+2-LTS** on Linux x86-64, OpenClaw
**2026.10.8**, and Node/npm **24.22.1 / 11.19.1**. The server mod, native
OpenClaw channel companion, strict deployment contract, compatibility gate,
local preflight, candidate packaging, and release refusal checks have source
implementations. The selected build uses Gradle **9.8.2**, Fabric Loom **1.19.7**,
Minecraft's **official** namespace, and the `jar` task.

The candidate is **not a supported or qualified release**. On 2026-12-05,
development verification passed Gradle `check`, 581 Java tests, 220 companion
tests, the server-only verifier over 390 classes, and packaging-boundary checks
after five Gradle execution sites migrated to `ExecOperations`. This does not
establish candidate or release assembly success.

An authorized online-mode server accepted an authenticated vanilla 26.3 client.
A `/worldspeaker ask` received an actual LAN-provider answer at 26.7 seconds;
a natural follow-up recalled that answer at 26.9 seconds. Both prompts used
`/no_think` and requested brief answers. These are individual development smoke
observations, not general latency or conversation qualification. An earlier
ordinary request timed out with the safe notice; its late result was not displayed.

The live integration depends on an **experimental repaired OpenClaw build**, not
stock OpenClaw. A separate host repair addressed expired supplemental reports:
after more than 60 seconds, the live host logged omission of one ACK and two
progress reports, and the next genuine provider reply succeeded. Formal pinned-Linux
qualification and host workspace/bootstrap/memory isolation remain unverified.
Persona use remains **INACTIVE / BLOCKED**, and both game abilities remain unavailable.

The historical 1.21.1 local build and unit checks passed on macOS/ARM64 with
Java 21.0.3 and Node/npm 24.15.0 / 11.12.1. That run performed no isolated server
install, EULA acceptance, actual OpenClaw host load, vanilla-client test, or
provider-backed conversation. The [current QA decision](docs/r01/qa/COMPAT-01.md)
for that historical 1.21.1 candidate remains FAIL; its artifact pair is not
eligible for T3–T6 or qualification. A fresh pinned rebuild is required first.
The [historical builder report](docs/r01/build/COMPAT-01.md) preserves the earlier
run and hashes; neither report qualifies the current 26.3 candidate.
See the generated [administrator requirements](docs/compatibility.md).
Players can read the [client and command guide](docs/player-compatibility.md).

**Conversation privacy:** `/worldspeaker ask <text>` keeps its input out of public
chat, but command input, local acknowledgements, and requester-targeted answers
enter the same shared character/game context; they are not confidential between
players. Natural-address and recognized follow-up input remains its original
public Minecraft chat line, visible to other players. Reply targeting is not a
privacy guarantee. Private administration is intended to stay separate and is
not intentionally copied into gameplay, but actual OpenClaw
workspace/bootstrap/memory isolation is unverified; stop deployment until
actual-host evidence verifies it. See the [conversation context and privacy
section of the player guide](docs/player-compatibility.md#conversation-context-and-privacy).
Optional attention subscriptions are disabled by default; when explicitly enabled,
bounded player-event facts can be attached only to a later admitted request by the
same requester and enter that same shared gameplay context. Those facts may be
processed by the configured agent and provider; they are not a private player
channel. See the server and player guides for the captured fields, retention
limits, and privacy boundary.

Worldspeaker grows out of an existing RCON-based God character on a private
Minecraft server. That prototype demonstrated the idea, but also exposed slow
replies, a shared message backlog, and unintuitive rules for addressing the
character. The goal is to improve the experience, not simply repackage those
limitations as a mod.

## Project requirements

- **Server-only installation.** Custom logic runs on the server. Players do
  not need Worldspeaker installed on their clients.
- **OpenClaw as the agent harness.** OpenClaw handles agent reasoning, memory,
  and tool activity. Worldspeaker connects that activity to Minecraft rather
  than introducing a competing agent runtime.
- **Separate player and admin experiences.** Players interact with characters
  in the world. Admins operate with the agents through OpenClaw without exposing
  private instructions, internal reasoning, or administrative conversations in
  game chat.
- **Simple customization.** God is a supplied preset, not a hard-coded identity.
  Persona is flexible creative context. Abilities are deterministic, typed,
  server-enforced contracts with refined, default-deny permissions.
  For each admitted live request, the companion adds the two selected ability
  contracts and only that requester's matching complete-grant summaries to the
  SDK-built agent context. They are metadata, not world observations or registered
  tools; both operations remain `UNIMPLEMENTED`, `UNQUALIFIED`, and `UNAVAILABLE`.
  The public God data preset is optional; configured persona use remains
  **INACTIVE / BLOCKED** behind the unqualified CHAR-02 publication control.
- **A reply within one second.** A player should receive character dialogue
  within **1,000 ms**, including queue time. It may be an acknowledgement before
  a longer answer, not a silent wait for complete investigation.
- **Clean dialogue.** RCON output, command feedback, tool traces, queue details,
  timings, and other telemetry stay out of player chat, including for operators.
- **Safe, verifiable effects.** The server checks current permission and world
  state, records consequential outcomes, and handles retries and uncertainty
  without blindly duplicating effects.

The [product specification](docs/specification.md) is the authoritative feature
contract. It covers human personas and non-human actors through epics, user
stories, and acceptance criteria, not a sequence of delivery milestones.

## Intended experience

Players should know how to address a character and continue a conversation
naturally. A quick answer needs no extra receipt; a longer investigation needs
a timely acknowledgement, truthful progress, and an answer or clear termination.
One player's repetitions must not prevent another player from being heard.
Relevant context should reach the character without processing every line of
ambient chatter as a new agent turn.

Exact, same-scope repeats coalesce for the full lifetime of live, serviceable
work. If that request terminates, matching repeats are refused through the
original capture time plus six seconds, inclusive; the refusal does not replay
or extend the old request. Changed input stays distinct. The in-memory guard is
bounded to eight keys per player and 64 globally and does not evict an unexpired
key to admit new work. These are implementation limits, not a live fairness or
latency qualification.

Longer work has a finite execution budget (30 seconds by default, configurable
from 1 to 30 seconds) and a separate fixed 15-second pending limit. A live request
may receive at most three queued/awaiting-answer notices at the selected 10-second
intervals. Expiry or cancellation ends local answer-delivery eligibility; it does
not prove that upstream provider work stopped.

The committed scope supports one configurable character per server,
vanilla-compatible chat and effects, and a small set of meaningful world
queries and actions. Custom client rendering, voice interaction, simultaneous
multiple characters, broad multi-loader/version support, a large character UI,
and autonomous unsolicited interventions are not promised features.

The selected first-response design accepts a complete OpenClaw public message
or a persona-configured integration acknowledgement; partial model streams do
not count. The initial [ability catalogue](docs/ability-contract.md) selects a
bounded player observation and controlled lightning: visual-only by default,
with separately authorized, capped, non-lethal single-target damage and no fire
or secondary world mutations. Neither ability is implemented or available yet.

These are design choices, not demonstrated capabilities. Exact integration
mechanisms and qualification evidence remain tracked in
[open decisions](docs/open-decisions.md). Ordinary completion targets are
distinct from first-response timing.

## Proposed architecture

```text
Players <-> Minecraft server mod <-> OpenClaw integration <-> Character agent
                                                               ^
                                                               |
                                                          Server admin
```

The mod owns game events, player feedback, world queries, and validated game
actions. OpenClaw owns agent activity. The integration connects the two and
keeps intentional public acknowledgements, progress, and answers separate from
private operations.

Replacing RCON alone will not solve the observed delays: the prototype's
recorded game actions took about 140 ms, while replies could wait minutes.
Queueing, conversation recognition, and stale context must be redesigned too.

## Documentation

- [Product specification: actors, epics, stories, and acceptance criteria](docs/specification.md)
- [Deterministic ability and permission contract](docs/ability-contract.md)
- [Architecture and interaction design](docs/architecture.md)
- [Open technical decisions and conservative candidate defaults](docs/open-decisions.md)
- [Measured latency baseline and failure analysis](docs/latency-baseline.md)
- [Private ability-policy administration procedure](docs/ability-policy.md)
- [CONV-06 offline evaluation procedure](tools/dialogue/PROCEDURE.md) (test-only; not live acceptance evidence)
- [Disposable remote Docker OpenClaw sandbox](tools/openclaw-sandbox/README.md)

## Distribution

`./gradlew assembleCandidate` is the candidate assembly entry point; successful
assembly of the current 26.3 port has not been verified. The candidate remains
explicitly unqualified. `./gradlew verifyReleaseCompatibility` refuses
release assembly without approved evidence bound to the exact artifact pair.
The reproducible [God preset data ZIP](build/presets/worldspeaker-god-preset-v1.zip)
is delivered as a candidate sidecar and inside the companion package. It is
ordinary data, not a client resource pack, installer, or activation mechanism;
see the [preset instructions](presets/god/README.md). Configured God persona use
is currently unavailable. A public alpha on CurseForge and/or Modrinth is a goal,
not an existing release or confirmed platform approval.

## License

GNU General Public License v3.0. See [LICENSE](LICENSE).
