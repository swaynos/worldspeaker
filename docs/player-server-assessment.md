# Offering repositories and read-only assessment

Offerings never use an item the player carries. Address the configured character
(or an alias) in normal chat:

> Player: Athena, I have an offering.
> Athena: Where is your offering? Look at a chest or barrel and tell me which one. Nothing will be taken.
> Player: The chest I'm looking at.
> Athena: This chest, then. May I consider all its contents? Nothing will be taken. Say yes to confirm.
> Player: Yes.

The server then assesses **all contents** of that repository and gives a short
qualitative answer. It does not withdraw, reserve, move, grant, trade, or reward
anything. A positive assessment is not a bargain or a promise of future acceptance.
Changes require another selection/confirmation; future transactions need their
own atomic revalidation and authorization contract.

## Deliberate scope

This is an actual **server-authored English conversation controller**, not model
negotiation, a new command, or an instruction for the model to call unavailable
tools. It recognizes bounded whole-turn English phrases (including “I have an
offering”, “I'd like to trade”, “the chest I'm looking at”, “this barrel”, “yes”,
“cancel”, and clarification requests). It does not claim general NLU or support
for every language. The display name and aliases come from existing configuration;
Athena above is only an example. Existing signed-chat authentication, readiness,
conversation grants, input bounds, rate limits and evidence admission still apply.

An unnamed answer is recognized only for the same player/connection while a
specific server question is pending, for at most 30 seconds after successful
publication. Other players' chat is never confirmation. Unrelated/third-party
chat, cancellation, expired questions, disconnect, death/respawn/world changes,
configuration/service/gate changes and old revisions invalidate recognition.
Rejected or malformed authenticated turns (including throttled turns) also revoke
old offering consent before returning, even if their error notice is deferred.
Every actual companion/acknowledgement/progress/error publication to the same
player connection revokes the old offering answer anchor and in-flight assessment.
Ambiguous delivery fails closed; definitely-unsent output and output to a different
viewer do not supersede consent. Offering-owned prompts use a distinct controller
path and arm recognition only after their own successful publication.
Normal addressed questions outside this flow continue to the companion. The
companion protocol remains v5 and its tool allowlist remains empty: it receives
no offering authority, repository coordinates, contents, private catalogue, or
new private persona material. No TypeScript/protocol extension is needed for
this local controller; adding model-driven intents later is a separate typed,
untrusted-proposal integration, not enabled by this change.

## Supported sources and access

Supported: placed vanilla chests, trapped chests (including valid double chests),
and barrels. Both chest halves must be loaded, accessible, unlocked, unobstructed,
and free of unresolved loot tables. Shulker boxes, ender chests, modded containers,
carried containers, cursor, hands, hotbar and player inventories are not sources.

Selection uses the authenticated player's server eye/view raycast and bounded
interaction reach, not model/client coordinates. The ray's chunks must already
be loaded. Vanilla interaction, live-player, world-border, reach, lock, obstruction,
container-validity and double-chest composition checks run before slot reads.
Reading an unresolved loot container can generate loot, so it is refused before
any `getItem` call. No menu is opened and no key/held-item unlock check is used.

Access is not an ownership claim. Unknown non-infrastructure mods fail closed;
`RepositoryAccessPolicy.register(modId, readOnlyCheck)` is the explicit integration
seam for a mod's actual access/protection check. There is no claim that vanilla
interaction checks cover third-party protection plugins. Servers with unsupported
mods cannot inspect repositories through this feature until integrated.

## Snapshot and worker boundary

A bounded server-owned session binds player/connection generation, world object
and dimension, configuration, character, service/gate generations, conversation,
answer anchor and revision. Selection retains a random identity, canonical chest
part positions, exact block-entity instances/topology, copied slots, and a private
contents fingerprint backed by full item/component equality, not just a lossy
JSON summary. Confirmation and each asynchronous completion revalidate it; gaze
must still resolve that repository (either half of the same double chest).

The worker receives only bounded sanitized item IDs/counts/unsupported-component
markers/nested contents, player ID and opaque selection/revision—not world
objects, coordinates, names/lore/NBT, permissions, claimed ownership or filenames.
At most 54 root slots, 128 total stack nodes, depth eight and 32 KiB are allowed.
Unknown/unsupported content prevents approval of the whole repository; nested
prohibitions cannot be hidden inside another item. Empty repositories are refused.

`repository-assess --root ROOT` and `repository-check --root ROOT` are fixed
**internal operator subprocess** boundaries, not player commands or model tools.
Their exact version-2 input/receipt shapes are implemented in
`repository-assessment.mjs`, `PlayerAssessmentSnapshot`, and
`RepositoryAssessmentBridge`. Only the active live catalogue and current policy
are used; missing/stale/incompatible active authority cannot fall back to a draft.
The receipt contains only qualitative status and an opaque catalogue/policy digest.
The server checks source freshness after assessment, runs a separate active-context
check before publication, and checks source freshness again. Failures are sanitized.
This is an assessment as of those checks, not a lock against subsequent external
catalogue/container changes or authorization for a future transaction.

## Legacy command and rewards

`/worldspeaker assess offering` now refuses with conversational guidance, **before
reading any held item**. The old version-1 held-stack offering adapter is refused.
`/worldspeaker assess reward` remains the existing independent, main-hand,
read-only qualitative assessment. Reward sourcing has not been redesigned.

Reward assessment retains its original direct-command packet/connection provenance,
bounded worker/mailbox and eight-second subprocess deadline. Actual held-stack
count and supported typed nested contents are copied read-only; unsupported
components remain unpriced, administrative items remain prohibited, and only
allowlisted qualitative tokens cross its existing player boundary. Console,
command blocks and execute-as cannot choose another player's held reward sample.
This remains an unqualified prototype, not a supported release or transaction API.
