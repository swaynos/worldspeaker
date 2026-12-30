# Private conversational installation

This runbook describes the owner-authorized installation of the existing native
milestone as a conversational character. It does not qualify the full release,
enable the economy, or establish genuine multiplayer/audio/gameplay acceptance.
Do not automatically operate a Minecraft client for qualification when the owner
has requested deployment without further in-game tests.

## Installed responsibilities

The Minecraft service owns authentication, addressing and visible dialogue. The
native plugin runs inside the existing stock OpenClaw gateway. Zeus has a dedicated
agent and workspace, `openai/gpt-6-luna`, medium thinking and no model fallbacks.
Player-session memory is separate from shared agent/workspace memory. Workspace
bootstrap injection, shared memory search and general host tools are disabled for
Zeus; the allowed tools are request-scoped Worldspeaker observations only.

Configuration, keys and memory stay on their respective service hosts. Engineering
source, package provenance and retained sanitized evidence stay on the engineering
host. Neither production service needs that host online.

## Minecraft operations

The private integration root is `$HOME/.local/share/worldspeaker/production`.
Use its `manage` wrapper, not an unqualified `docker compose up` using only the
original service file. The wrapper combines the original service and environment
with the private Worldspeaker overlay. It does not replace or edit the original
setup repository.

```sh
WS="$HOME/.local/share/worldspeaker/production"
"$WS/manage" config --quiet
"$WS/manage" up -d --no-deps --wait --wait-timeout 240 minecraft
```

The overlay retains the existing service image by digest, game and voice ports,
world directory, authentication and Voice Chat configuration. It mounts the pinned
Java and helper Node distributions read-only, the private peer configuration, and
an owner-only startup reference. The Minecraft config directory must be owned by the service user and mode `0700`; the installation records its original mode for rollback. This permission narrowing does not change Voice Chat configuration contents. The Fabric JAR and Fabric API are normal server
mods. `worldspeaker.exchange.enabled=false` is explicit. No exchange journal root
or economic operator is provisioned by this conversational installation.

For maintenance, check for players, save and stop cleanly using the established
server procedure. Never use `down -v`, replace the world directory, or discard
player progress to remove an integration. The two older sandboxes are separate
services and are not dependencies of this installation.

## OpenClaw operations

Keep the existing gateway launch agent, provider route, agents, sessions and
Discord configuration. The installation adds a native plugin load path, its
channel, a dedicated Zeus entry and an exact channel/account binding. Do not
start a second production gateway or replace the stock host with a customized
build. Routine gateway health and configuration validation are operational checks,
not genuine player acceptance.

The plugin and its pinned peer dependencies live under the private integration
root. Review compatibility before updating either OpenClaw or the production
runtime. The startup bundle bytes and peer credential must agree on both hosts.
The companion keeps the server TLS private key; Minecraft keeps the CA certificate
and shared peer credential. Do not copy the companion TLS private key or provider
authentication into the repository or the engineering evidence.

The installation uses 30-day player-session retention. Forgetting managed memory
does not erase older host archives or backups. Do not promise confidential public
chat, erasure from backups, or qualified cross-player privacy.

## Availability and renewal

Start the companion before restarting Minecraft. This milestone makes only three
reconnect attempts (after 1, 2 and 4 seconds). If companion downtime exhausts
those attempts, restore the companion first, then save and restart Minecraft
normally. A healthy Minecraft container alone does not prove its character
connection has recovered. Do not change retry limits or bypass authentication as
part of an operational restart.

The [source-only recovery extension](transport-recovery.md) changes transient
backoff and terminal-denial handling, but is not installed in this milestone.
Do not assume its behavior is active until a separately authorized matching
package upgrade is verified. The installed recovery instructions above remain
in force.

Ordinary public chat deliberately addressing Zeus and `/worldspeaker ask TEXT`
are the player interfaces. Ambient messages, whispers and passive offerings must
not initiate an agent turn. Character speech uses the plain `Zeus:` form, not a
`[Worldspeaker]` prefix. Unavailable providers must not authorize effects or block
ordinary gameplay.

The private installation record identifies the WSS listener and backup locations.
Leaf TLS certificates have a 90-day lifetime and their private CA a one-year
lifetime. Renew before expiry using correctly scoped identities; maintain owner-only
permissions, verify the chain and restart the companion so it loads the new leaf.
Do not bypass certificate verification to restore connectivity.

## Recovery

A fresh consistent backup must precede each production change. Keep credentials
and unredacted backups on their original hosts. Preserve an independently verified
copy, its manifest and checksum, the original startup/configuration and the exact
installed package hashes. A rollback restores only the integration and startup
configuration unless a separate world-data recovery is genuinely required.

To disable Zeus, stop the affected services cleanly, remove only the recorded
Worldspeaker plugin/channel/agent additions and mod/runtime overrides, and restart
the original configurations. Preserve player-session and transaction evidence.
Do not restore an old world simply to remove the mod. Never erase a paid obligation
or repeat an effect whose outcome is unknown.

## Deferred functionality

Exchanges and economic Discord administration are not enabled by this runbook.
The existing production adapter, offering-context improvements, transaction
coverage and policy-change recovery need separate continuation before trade is
enabled. Do not describe the conversational installation as full delivery or as
owner acceptance of the economy. Obtain explicit owner production acceptance
before retiring either existing sandbox; first preserve any unique material.
