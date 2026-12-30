# Administrative mutation catalogue and execution adapter

## Status

Production exposes only read-only administrative tools (`worldspeaker_admin_status`
and `worldspeaker_admin_players`). All mutation handlers remain default-off
(`mutationsEnabled: false`) and are not registered in the read-only plugin.

Core components:

- Strict typed operation catalogue: `companion/src/administration/operation-catalogue.mjs`
- Journal-backed in-process executor: `companion/src/administration/execution.mjs`
- Durable SQLite journal with event deduplication and confirmation binding: `companion/src/administration/journal.mjs`

## Catalogue

Every operation rejects unknown fields, argument coercion, selectors, non-JSON
objects, and accessors. Validated arguments are copied and deeply frozen.
Player targets accept a username or canonical UUID; identity resolution and
ambiguity checks belong to the Minecraft handler. There is no console, shell,
Docker, or arbitrary command fallback.

| Operations | Parameters | Confirmation |
| --- | --- | --- |
| `whitelist.add`, `whitelist.remove` | player | No |
| `player.kick` | player, optional reason | No |
| `player.ban` | player, optional reason | Yes |
| `player.unban` | player | No |
| `player.operator.grant` | player | Yes |
| `player.operator.revoke` | player | No |
| `player.gamemode` | player, mode | No |
| `player.teleport` | player, dimension, position | No |
| `player.teleport_to_player` | player, destination player | No |
| `player.experience.add` | player, amount, points/levels unit | No |
| `player.experience.set` | player, amount, points/levels unit | Yes |
| `player.effect.apply` | player, effect, duration, amplifier, particle flag | Yes |
| `player.effect.clear` | player, optional effect | Yes |
| `player.spawn.set` | player, dimension, integer block position | Yes |
| `inventory.give` | player, item, count | No |
| `inventory.remove` | player, item, count | Yes |
| `inventory.clear` | player | Yes |
| `world.time.set` | dimension, ticks | No |
| `world.weather.set` | dimension, weather, optional duration | No |
| `world.difficulty.set` | difficulty | Yes |
| `world.gamerule.set` | registered rule, typed boolean/integer value | Yes |
| `world.spawn.set` | dimension, integer block position | Yes |
| `world.border.set` | dimension, diameter, transition duration | Yes |
| `world.save` | none; service-owned job only | No |
| `economy.prohibition.set` | item, direction, prohibited boolean; operator-file scope | Yes |
| `worldspeaker.conversation.set` | mode, up to 32 canonical player UUIDs; startup-file scope | Yes |
| `worldspeaker.access.denial.set` | ability, denied boolean; startup-file scope | Yes |
| `worldspeaker.policy.rollback` | backup ID; startup-file scope | Yes |
| `configuration.set` | setting (`maxPlayers`, `motd`, `viewDistance`, `simulationDistance`), typed value | Yes |
| `configuration.rollback` | controlled backup ID | Yes |
| `lifecycle.stop`, `lifecycle.start`, `lifecycle.restart` | none | Yes |
| `backup.create` | none; offline world/player lists only | Yes |
| `backup.verify` | controlled backup ID | No |
| `backup.restore_isolated` | controlled backup ID; private copy only | Yes |

## Trusted execution contract

`AdministrativeExecutor` requires an explicit target (`{server, worldId}`) and
named trusted handlers implementing `capture`, `apply`, and `verify`.
`mutationsEnabled` defaults to `false` and is a construction option, never a
tool argument.

The ingress adapter must supply authenticated event metadata and an authority
object (`origin`, `assertCurrent()`, `async authorize()`). Neither origin
metadata, event slots, authority callbacks, nor confirmation text may come from
model-generated arguments.

- **Prepare:** `propose()` validates the operation and authority, captures
  current preconditions, and records the proposal in the journal keyed by the
  originating event. Confirmation-protected operations require the same human
  in the same guild/channel on a later event, with expiry tracked against a
  durable monotonic high-water clock.
- **Commit:** `execute()` derives confirmation requirements from the catalogue,
  rechecks posting permission after any queue wait, verifies exact preconditions
  inside a synchronous transaction, marks the record executing, and invokes the
  effect at most once.
- **Verify and recover:** Handlers independently read resulting state and return
  `{verified, target, observation}`. Lost acknowledgements or post-dispatch
  failures record `unknown` without replaying. `recoverInterrupted()` marks
  interrupted `executing` records `unknown` after exclusive ownership is
  established.

## Checks

```sh
npm run test:administration
npm run check
```
