# Worldspeaker

A server-only Minecraft mod that brings customizable AI characters to your
world, powered by OpenClaw. Players interact in-game while admins manage
agents behind the scenes—no client installation required.

## Status

**Private conversational deployment; exchanges disabled. NOT release-qualified
or owner-accepted.** On 2026-12-17 the owner authorized installing the existing
milestone in the private SMP without further automated Minecraft interactions.
The server-only mod and native stock-OpenClaw integration are installed with a
dedicated Luna/medium/no-fallbacks Zeus agent. Economic exchanges and economic
Discord administration are not enabled. Both existing sandboxes are retained.
See the [private deployment record](docs/qualification/private-conversational-2026-12-17.md)
and [operation and recovery guide](docs/private-conversational-operation.md).
This installation does not establish gameplay, multiplayer, audio, latency or
owner acceptance, and does not unblock the separately guarded release assembly.

The preceding development milestone demonstrated an authenticated exchange. On 2026-12-16, an authenticated
Minecraft client negotiated with Zeus through a native channel on **stock
OpenClaw 2026.12.4**, using `openai/gpt-6-luna`, medium reasoning and no fallbacks.
The opt-in Minecraft policy collected 16 iron ingots from an explicitly agreed
barrel and delivered one diamond to a separate adjacent barrel. Five unrelated
dirt blocks remained untouched. Repeating confirmation produced no additional
effects; the saved journal was complete with no outstanding obligations.

That demonstration used an **isolated restored copy** of an existing SMP world,
not the live SMP server. Source revision `786e17b` was gameplay-tested;
`795dc1b` subsequently clarified drafting once per player message and added a
regression test. The wording correction has not been retested with live inference.
See the [milestone qualification record](docs/qualification/authenticated-exchange-2026-12-16.md)
for the exact evidence and its limits, and [next iteration](docs/NEXT-ITERATION.md)
for the development-resumption guide.

The pinned development target is Minecraft Java **26.3**, Fabric Loader
**0.20.1**, Fabric API **0.169.0+26.3**, Java **25** / Temurin
**25.0.5.1+2-LTS**, stock OpenClaw **2026.12.4**, and Node/npm
**24.22.1 / 11.19.1**. Builds use Gradle **9.8.2**, Fabric Loom **1.19.7**,
Minecraft's **official** namespace and the `jar` task. The selection is pinned,
not a claim that 26.3 will remain the latest stable release. Review the
[deployment manifest](compatibility/deployment.json) before changing versions.

The server-only production-mode JAR and native companion archive can be built
independently. A production-mode artifact is not production approval. Full
distribution, economy, recovery, multiplayer privacy, Voice Chat audio,
performance and live administration qualification remain incomplete.
Non-item abilities remain unavailable. The native Zeus character card is
distinct from the historical, still-blocked God preset publication path.

**Conversation privacy:** natural-address input is ordinary public Minecraft
chat. `/worldspeaker ask <text>` keeps its input out of public chat; it does not make
the external model or administrators unable to access the conversation. The
native companion implements player-scoped session epochs and memory expiry,
but genuine multiplayer isolation and the wider host's bootstrap, workspace,
retention and administrative boundaries are not fully qualified. Historical
player-guide references to a shared legacy session are not proof of the native
channel's routing behavior. Do not promise confidential conversations or deploy
on the strength of targeted replies or unit tests alone.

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

Except for the bounded milestone described above, these are design choices, not demonstrated capabilities. Exact integration
mechanisms and qualification evidence remain tracked in
[open decisions](docs/open-decisions.md). Ordinary completion targets are
distinct from first-response timing.

## Architecture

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

The native channel uses the supported stock OpenClaw SDK; it does not require
a customized host or use RCON to authorize exchanges. Historical RCON latency
and older host-repair findings remain useful context, not the current integration.

## Documentation

- [Development handover and next engineering work](docs/NEXT-ITERATION.md)
- [Authenticated exchange milestone and qualification limits](docs/qualification/authenticated-exchange-2026-12-16.md)
- [Independent native builds](docs/native-independent-build.md)
- [Client and command guide](docs/player-compatibility.md)
- [Historical builder report](docs/qualification/historical/COMPAT-01-build.md)
  and [previous QA decision](docs/qualification/historical/COMPAT-01-qa.md)
  (superseded 1.21.1 evidence, not current qualification)
- [Product specification: actors, epics, stories, and acceptance criteria](docs/specification.md)
- [Deterministic ability and permission contract](docs/ability-contract.md)
- [Architecture and interaction design](docs/architecture.md)
- [Open technical decisions and conservative candidate defaults](docs/open-decisions.md)
- [Measured latency baseline and failure analysis](docs/latency-baseline.md)
- [Private ability-policy administration procedure](docs/ability-policy.md)
- [CONV-06 offline evaluation procedure](tools/dialogue/PROCEDURE.md) (test-only; not live acceptance evidence)
- [Disposable remote Docker OpenClaw sandbox](tools/openclaw-sandbox/README.md)

## Distribution

Use `gradle assembleProductionJar` with the exact pinned tools to build the
server-only production-mode JAR, and `sh companion/native/build.sh` to build the
native stock-OpenClaw companion. The Gradle wrapper JAR is absent; install the
pinned Gradle distribution explicitly. Follow the
[independent build instructions](docs/native-independent-build.md).

`gradle assembleCandidate` is the separately guarded distribution entry point;
full candidate qualification is incomplete. `gradle verifyReleaseCompatibility`
refuses release assembly without approved evidence bound to the exact artifact
pair. The milestone tag is a source checkpoint, not a supported release.
The reproducible [God preset data ZIP](build/presets/worldspeaker-god-preset-v1.zip)
is delivered as a candidate sidecar and inside the companion package. It is
ordinary data, not a client resource pack, installer, or activation mechanism;
see the [preset instructions](presets/god/README.md). Configured God persona use
is currently unavailable. A public alpha on CurseForge and/or Modrinth is a goal,
not an existing release or confirmed platform approval.

## License

GNU General Public License v3.0. See [LICENSE](LICENSE).
