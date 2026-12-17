# Historical COMPAT-01 builder evidence — 2026-10-28

This is a public summary of the preserved local implementation report for the
old Minecraft 1.21.1 candidate. It is **not current qualification** and grants
no release, installation, provider or game authority. The full original report
remains in restricted engineering evidence; it previously lived in an ignored
`docs/r01/` directory and was missing from clean source clones.

The [latest QA decision](COMPAT-01-qa.md) for that historical candidate was
**FAIL for qualification**. These are historical builder artifacts only:

| Artifact | Bytes | SHA-256 |
| --- | ---: | --- |
| `worldspeaker-0.1.0-dev.1.jar` | 46,006 | `cecd300e85c23df429c426370acbfbb6c3ab8da5b4fe5a0205645d276983c4f2` |
| `worldspeaker-openclaw-channel-0.1.0-dev.1.tgz` | 24,275 | `e0c3702d472706bee2736c98349e1e181702823ecde1c78924ba605ee63faa23` |

The original builder used a dirty macOS ARM64 tree, Temurin 21.0.3, Node
24.15.0 and npm 11.12.1, not the then-pinned Ubuntu 24.04 x86-64 environment,
Temurin 21.0.13, Node 24.22.1 and npm 11.19.1. Six Java tests, five companion
tests and local metadata/package checks passed in that historical scope.
The actual OpenClaw host, provider, authenticated client and dedicated server
were not run. No EULA was accepted and no game ability was available.

QA found the old companion archive stale even after offline boundary repairs.
Do not execute T3–T6 against the historical hashes above. Rebuild on the
selected pinned platform and obtain the necessary actual-host evidence before
attempting those qualification stages.

This historical disposition does not qualify or invalidate the separate
Minecraft 26.3 authenticated-exchange development demonstration. The deployment
manifest remains unqualified, and no supported release is approved.
