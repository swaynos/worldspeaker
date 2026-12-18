# Player memory scope and expiry

This source-only repair is not installed in the private SMP gateway. Do not
change real player memory, provider authentication or unrelated agents while
qualifying it. The existing dedicated Zeus configuration uses 30-day managed
retention; this repair does not change that policy or create a sliding lifetime.

## Ownership

`companion/src/player-memory.mjs` stores private scope/epoch metadata in SQLite.
The namespace binds server, world, character and agent; each scope additionally
binds the authenticated player. Stock OpenClaw holds the dialogue sessions.
An opaque random epoch selects the native route, so different players, worlds
and replaced epochs do not share a conversation merely because names match.

The memory root must be a canonical owner-only directory. The database must be
an owner-owned, regular, single-link private file. The database schema remains
unchanged. Keep the dedicated agent's shared-memory search and workspace
bootstrap disabled as configured; metadata isolation alone does not prove that
a generally privileged host agent cannot access other data.

## Observed expiry is irreversible

Previously, expiry was a reversible wall-clock comparison. If a lease or a new
admission noticed that retention had elapsed, a subsequent clock rollback could
make that same epoch usable again, even after closing and reopening the database.
A clock observed earlier than the epoch's creation had the same revival problem.

The owner now persists a revocation before returning an observed expiry. It
samples the clock once for that check and fails closed on an invalid time or
missing scope. Restoring a former clock value does not un-revoke the epoch.
The update matches both scope identity and exact epoch, never a display name.
Request-scoped observations and final responses continue to require a valid
lease; their closures cannot regain access after the clock returns.

Revocation is not deletion. An active lease immediately becomes invalid, but
host-session cleanup waits until it is released. Successful cleanup removes only
that managed epoch and permits a fresh random epoch. If cleanup fails or remains
uncertain, the scope stays revoked; another player is unaffected. Explicit
forgetting follows the existing scoped cleanup path, with existing host archives
and backups retained. Do not claim retention expiry erases those backups.

## Evidence and limits

`companion/src/test/player-memory-expiry.test.mjs` has failing-before and
passing-after checks for active expiry, rejected admission, database reopen,
clock reversal, successful fresh-epoch cleanup, another player's isolation and
actual request-scoped tool closures. Existing memory and observation tests remain
part of the regression suite. All use disposable local stores and fake clocks;
none reads a real player's memory or contacts a model.

These checks establish module/database and tool-lease behavior, not genuine
model recall, a whole-gateway restart, secure historical-backup erasure or live
multiplayer privacy. Those demonstrations remain part of final delivery and
must retain the existing no-Minecraft-automation boundary until authorized.
