# Request-scoped offering context

This source change is not installed in the private conversational deployment.
Live exchanges remain disabled. Do not resume automated Minecraft interactions
or claim natural-negotiation acceptance from these offline checks.

## Ownership and data

Minecraft retains a selection only after the player identifies an authorized
world container, explicitly consents to inspection and the private operator
assesses it. Before dispatch, Minecraft checks the original player, connection,
world, service epoch, access, exact container identity, contents and active
catalogue again. Starting another assessment immediately retires the previous
snapshot and its review, before choosing a container or asking new inspection
consent. Abandoning the replacement cannot restore the old snapshot. No
player-inventory API exists in this observation path.

The optional `offering` request property contains the requesting player's ID and
dimension, an opaque selection ID, the immutable catalogue revision, dispatch-time
provenance and bounded aggregate item IDs/counts with a modified-item flag. It
contains no coordinates, arbitrary item names/lore/components, nested contents,
full price catalogue, private rational prices, permission grants or consent.
The complete observation is limited to 4,096 UTF-8 bytes and 54 item rows. An
oversized/unavailable observation is omitted, never silently truncated into a
purported complete offering. The existing selection retention is five minutes;
this does not approve a new agreement lifetime or negotiation band.

The native `worldspeaker_offering` tool exposes that snapshot only to the matching
prepared requesting-player run. It takes no target arguments, is single-use,
returns detached data and expires with the transport/player-memory lease. It is
not a live-world query and creates no execution authority.

## Economic feedback and late responses

After a hypothetical draft, Minecraft can include its economic comparison in the
next request's offering context. The comparison names only that draft and reports
`APPROVED`, `INSUFFICIENT`, `PROHIBITED` or `UNRESOLVED`. For a priced, permitted
single-payment/single-reward comparison it can report the exact minimum payment
count, using integer rational ceiling arithmetic. It never sends the underlying
private per-item valuations. `APPROVED` means only the value comparison passed;
it is not an accessible destination, a transfer plan, an agreement, collection
consent or a payment/reward receipt. Feedback does not itself move anything.

The Java conversation owner retains the selection ID captured for each forwarded
request. It passes that ID to the policy only after the matching final answer is
successfully published. The model neither supplies nor chooses that binding.
A request without an observation cannot submit a draft to the exchange policy,
and a delayed draft cannot be applied to a newly assessed container, even for the
same player and identical item contents. Current permissions, contents, economic
proof and the existing explicit agreement/consent gates remain mandatory.

This feedback arrives on a later addressed request; it is not an unrestricted
price-query tool or same-turn interactive economic lookup. Genuine model use and
natural revised negotiation remain unverified.

## Compatibility and qualification

See the [offline engineering check record](qualification/offering-context-2026-12-17.md)
for observed results and its explicitly skipped/remaining checks.

The additive v5 field uses deployment manifest revision `mc263-native-04`. The
manifest digest changes on both peers and in their shared startup bundle, so old
and new packages are not a qualified mixed pair. Keep the installed revision-03
packages/configuration until a separately authorized paired upgrade. Such an
upgrade must also explicitly allow `worldspeaker_offering` in the dedicated
agent's request-scoped tool policy; packaging a tool does not grant its use. The formal
v5 schema requires the registered offering-context vocabulary for audience,
dimension, uniqueness and byte-bound validation; generic JSON-schema validation
alone is insufficient.

Java/TypeScript shared fixtures, the native tool lease tests, server-only fake
container ports and the actual offline ingress/conversation/parser/mailbox
lifecycle exercise these boundaries. They do not constitute a real player,
genuine inference, transaction recovery, economy coverage, multiplayer/privacy,
audio or production acceptance. Multi-slot/mixed transactions, separate explicit
destination selection, progression/exploit coverage and paid-obligation recovery
remain separate work.
