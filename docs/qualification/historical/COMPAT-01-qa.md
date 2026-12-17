# Historical COMPAT-01 QA disposition — 2026-10-28

**FAIL for qualification.** This public summary preserves the disposition of
the old Minecraft 1.21.1 candidate; it is not a new review or current release
approval. The full original QA report remains in restricted engineering
evidence. It previously lived in ignored `docs/r01/` material, which made its
packaging references unavailable from a clean clone.

The historical candidate companion archive was stale. No clean pinned candidate
pair, dedicated-server installation, genuine OpenClaw/provider run or
authenticated vanilla-client qualification was obtained.

| Criterion | Historical disposition |
| --- | --- |
| Selected target versus qualification | Passed in offline scope only |
| Exact stack, clean install and client evidence | Open; stale artifact and external qualification blocked |
| Metadata and release enforcement | Offline retests passed; no approved release evidence |
| Private diagnostics and closed authority | Partial; actual host/player privacy unverified |

QA-001–006, 008–018 eventually passed their explicitly limited offline,
contract, parser, routing, lifecycle, checksum or loopback retests.
QA-007 remained partial with clean-install/host qualification blocked.
Closing those code findings did not make the stale artifact eligible for T3–T6.
Both selected non-item game abilities remained unavailable.

Do not treat builder logs, package listings, mocks or type checks as runtime
qualification. Do not reuse the historical JAR and TGZ hashes as accepted
artifacts. The separate Minecraft 26.3 development milestone requires its own
artifact-bound qualification and explicit production acceptance; this summary
does not supply either.
