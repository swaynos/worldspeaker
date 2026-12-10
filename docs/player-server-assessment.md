# Read-only held-item server assessment

`/worldspeaker assess offering` and `/worldspeaker assess reward` assess the
requesting authenticated online-mode player's current main-hand stack, including
its actual count. These are **server assessments**, not character negotiation.
They require no companion AI and do not transfer, consume, create or modify items,
execute abilities, or change the world. Server chat is not confidential.

Only a qualitative conclusion reaches the player: permitted/resolved, resolved
with an owner-authored preference, prohibited, unresolved, or unavailable. No DE,
price, catalogue, rule contents, credentials, paths or internal errors are emitted.
The owner-preference wording is grounded in the active engine's appliedRules;
it is not a subjective tier, invented price, or model estimate.

The same original-command-output and authenticated packet/connection provenance
checks used by conversation ingress bind identity; execute-as, console and command
blocks cannot select somebody else's held stack. Extraction happens on the server
thread. Only a serialized immutable bounded snapshot enters the worker, using the
startup-configured absolute operator executable with fixed `player-assess --root`
arguments and stdin data. No shell, request-selected paths, modes or catalogue
hashes. One active/queued assessment per player, a four-request global queue, one
worker, an eight-second subprocess deadline, and an eight-entry completion mailbox
with at most two publications per Fabric tick bound work. The unbounded vanilla
server.execute queue remains forbidden by the packaged-JAR gate. Replies target only
the still-current connection. Disconnect/reconnect cannot redirect an old reply.

Minecraft 26.3 `DataComponents.CONTAINER` and `BUNDLE_CONTENTS` are recursively
extracted from actual typed item contents (depth 8, at most 128 stacks). Modified
components are represented by an unsupported marker, never silently stripped for
pricing; names/lore/raw NBT are not passed to the subprocess. Unparsed block-entity
state, spawners (including pig/zombie variants), modified ordinary stacks and
containers are conservatively unresolved for value. Supported typed contents
still undergo policy checking. A limit violation refuses assessment, never
approves a truncated tree. All four command-item IDs are prohibited on both
sides, renamed or nested, with an unconditional administrative floor.

The Node operator resolves only the active live catalogue, verifies saved input,
source/snapshot/catalogue identity, and rejects stale valuation/taxonomy/rules.
Current policy-only changes apply immediately. Missing/corrupt state or timeouts
produce only unavailable, never permission. All arbitrary output is discarded by
Java unless it exactly matches one allowlisted token.

For an honest owner-preference demonstration, use a normal unmodified dirt stack
under the retained owner rule. Use an unmodified known ordinary item with no
appliedRules as a control, after privately verifying its token. Do not label an
unknown item as an allowed control. An explicit before/after owner-config change
requires operator rebuild and activation and must be restored; no command can
modify owner rules. The production JAR route remains prototype-only, not release
qualification.
