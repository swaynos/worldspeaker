# Private conversational installation — 2026-12-17

## Scope

The owner authorized direct installation of the existing milestone and requested
that automated Minecraft interactions stop. The Fabric mod and native plugin are
installed for conversation. Exchanges are explicitly disabled, economic Discord
administration is not configured, and both older sandboxes remain intact.

This is not a release qualification, a live gameplay demonstration, economic
acceptance or explicit owner production acceptance. No additional feature work
or in-game acceptance testing is implied by installation. The full candidate
release gate and its unqualified manifest remain unchanged.

## Installed artifacts

Runtime source is the authenticated-exchange milestone at `6db6204`. Later source
commits repair only the isolated native lifecycle fixture and documentation.

| Package | SHA-256 |
| --- | --- |
| Fabric JAR | `49d7c423f39ab86bec8bc1e291104a53d608ad7e68c4d9274945d750da19ba88` |
| Native companion | `4b1c5a7c9b25d13e8238ce891e5555390dbad263db97665c5872aecb681304df` |

Minecraft retains its existing world, authentication, game/voice ports, service
image and Voice Chat configuration. The installation adds Fabric API and mounts
the pinned Java and helper Node runtimes. The private bootstrap requires narrowing
the Minecraft config directory to owner-only access; the original mode is recorded
for rollback. Its existing configuration-file contents are preserved.

The plugin runs in the existing stock OpenClaw 2026.12.4 gateway. A dedicated Zeus
agent selects `openai/gpt-6-luna`, medium thinking and no model fallbacks. Its
credential uses the existing authorized OpenAI route on that host. Existing agent
entries, Discord routing, sessions and provider configuration are preserved.
Workspace bootstrap injection, shared memory search and general host tools are
disabled for Zeus. Managed player-session retention is 30 days; archives and
backups are not claimed erased by expiry.

## Evidence and limits

Fresh pre-installation checks passed 757 Java tests, 120 economic tests and
219 TypeScript + 4 archive + 16 native companion tests, with no failures or skips.
The isolated stock-host lifecycle check additionally passed TLS rejection,
wrong-key/replay rejection, Java reconnect, cancellation without late publication,
and exact request-scoped dimension output after repairing private-memory
provisioning and explicitly admitting its generated fixture player. Its provider
was scripted; it is not genuine inference or gameplay evidence.

The fresh Minecraft backup was independently restored and all 179 files matched.
The stock-host backup verified 59,110 regular/hard-linked files and 49 symlinks.
Backups, credentials and unredacted host state remain on their respective hosts;
sanitized installation and recovery evidence remains on the engineering host.

Operational health, configured provider authentication and the authenticated
Minecraft/companion connection establish installation readiness only. No new
player-visible Luna dialogue, exchange, real human Discord command, multiplayer
privacy or audio outcome is claimed. One earlier isolated client input attempt
produced no observed reply and is not counted as a pass; game automation stopped
when the owner corrected the scope.

## Operation and remaining scope

Follow the [private conversational runbook](../private-conversational-operation.md).
Start the companion first. This milestone stops after three reconnect attempts;
if an outage exhausts them, restore the companion and restart Minecraft normally.
A healthy container alone does not establish the character connection.

Bounded offering context, natural renegotiation, wider economic/transaction
coverage, policy-change recovery, Discord economic administration and the wider
production qualification remain deferred. Do not collect from player inventory,
automatically replay uncertain effects, erase obligations or retire the older
sandboxes without the required explicit owner production acceptance.
