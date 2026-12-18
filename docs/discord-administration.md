# Discord administration authority

This describes source-only engineering, not an enabled production feature.
The configured private administration channel is `1582881637975199766`
(`#bot-creepy-smp`). Any authenticated human currently permitted to post there
may administer Worldspeaker. There is no Worldspeaker sender or role allowlist.

## Identity, admission and authority are different

Stock OpenClaw authenticates the Discord interaction and supplies its sender,
account, exact channel and invocation metadata. Worldspeaker requires the
configured Discord account, exact guild text channel and native origin. It
rejects threads, DMs, another account, missing/malformed metadata and internal
gateway clients. A matching sender ID in an arbitrary message body is not an
identity. Administrative requests never go through Zeus or dispatch an agent.

The SDK `isAuthorizedSender` flag denotes membership in the host's sender policy;
it does not prove or disprove a human's current Discord posting permission.
`requireAuth: true` imposes that host sender list as an additional plugin gate.
Worldspeaker instead registers `requireAuth: false`, requires the SDK marker to
be a boolean, and independently verifies the narrower authority it actually
needs. This flag does not enable anonymous or unverified Discord identities.

For each operation, fresh authenticated REST reads retrieve the bound channel,
guild role definitions and the sender's current guild membership. The check
requires VIEW_CHANNEL and SEND_MESSAGES, applying the everyone, aggregate-role
and member overrides in Discord order. It rejects bots, system users, pending
members, active/invalid timeouts, unknown roles, unavailable API responses and
uncertain permissions. Current guild owners and administrators retain Discord's
implicit channel rights. Unknown results never authorize an operator request.

A removal of posting rights takes effect on the next authorization check, even
if the SDK sender flag is still true. A false sender-list flag cannot prevent an
otherwise eligible human from using the plugin once the host admits the
invocation. Authorization is not retroactive cancellation of an already dispatched
operation. An interrupted effect remains unverified; do not automatically retry.

## Stock host policy must be compatible

The stock Discord native wrapper applies channel and sender admission *before*
plugin dispatch. A configured global command, guild, channel, user or role
restriction can therefore block a human before Worldspeaker can check posting
rights. Changing the plugin flag does not bypass those restrictions. Do not
patch installed OpenClaw code, invent a private SDK bypass, or remove unrelated
channel/owner policy to conceal that conflict.

Before enabling administration, inspect the current host configuration without
exposing its token or copying credentials. Ensure the selected account can admit
the exact administration channel without a second sender/role allowlist. Preserve
all existing unrelated channels, bindings, commands, agents and sessions. An
explicit `allow: true` entry for the new target channel, without user/role filters,
is sufficient only when inherited/native-command restrictions also permit the
posting-based rule; verify that through the actual stock wrapper. Do not assume
a channel wildcard safely preserves restrictions on other host commands.

A read-only check of the canonical Cerberus configuration during this engineering
iteration found the default Discord account enabled with `groupPolicy: open`, no
configured global command sender restriction, and no administration binding or
exact target-channel entry. This is a scoped configuration observation, not a
Discord access or delivery demonstration. Recheck at the separately authorized
paired upgrade; add only the required target binding and compatible admission,
not a broad rewrite. If a conflicting host policy is present then, surface it
instead of silently narrowing the posting-rights rule or weakening unrelated
permissions. Administration and exchanges stay disabled until authorized.

## Operator results and economic activation

Commands are parsed through the bounded existing grammar, not model output or
shell evaluation. The economic operator accepts only its narrow mutually
TLS-authenticated API. Configuration, catalogue and item commands use that API;
managed player forgetting uses the scoped memory owner. Credentials remain on
their host and never enter command text, model context or ordinary replies.

An operator save/activation response does not prove Minecraft adoption. Replies
say that adoption is unconfirmed. The existing console-only `wsobligations`
report exposes current Minecraft-owned economic state without prices. Its future
Discord management bridge, obligation operations and independent audit coverage
remain separate unfinished work. No response authorizes arbitrary item grants,
journal edits, unknown-effect replay or automatic debt cancellation.

## Evidence and limits

Direct regressions reproduce the prior second-allowlist bug, then test both SDK
flag states with current human posting permission, revocation, bots, malformed
metadata and wrong contexts. Existing role-precedence and memory tests remain.

`tools/native-check/discord.sh` builds the exact package into a pinned stock
OpenClaw/Discord host with a real private mutual-TLS economic fixture and mocked
Discord REST facts. It checks the real SDK's false-list admission and revocation,
internal-client refusal, compatible native posting rights, wrong-channel and
configured restrictive-host rejection, without model dispatch. The restricted
scenario is an intentionally incompatible host-policy check, not proof that a
restricted installation meets the posting-only objective. Both scenarios must
exit normally; a printed PASS followed by a timeout is not a successful run.

These fixtures do not authenticate a real human, contact the actual channel or
establish live permission-revocation behavior. Genuine human Discord operations,
private response presentation, complete management functionality, deployment
and explicit owner acceptance remain necessary for final delivery.
