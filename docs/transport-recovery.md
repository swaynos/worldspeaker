# Companion transport recovery

This is an undeployed source extension, not a claim about the currently installed
conversational packages. Production keeps its existing revision and exchange-off
setting until a separately authorized paired upgrade. No game server or world
interaction is needed for the component tests described here.

## Retry connections, never effects

A temporary companion outage no longer exhausts a three-retry lifetime budget.
The single bounded owner/scheduler retries with saturating 1, 2, 4, 8, 16, 32 and
then 60-second waits. The finite counter cannot overflow; neither the task queue
nor the number of outstanding connection attempts grows with outage duration.
These are engineering operating defaults, not bargaining or agreement policy.
Thirty seconds of sustained authenticated health resets the backoff. A brief
welcome followed by another outage does not continually reset it to one second.
The existing heartbeat, five-second handshake and outbound bounds remain.

Transient connection failures, DNS resolution failures, local handshake silence,
recoverable HTTP upgrade failures and documented peer-health/busy close codes
can retry. Every connection attempt uses fresh generation identity and the same
configured trust/binding requirements. Losing a connection fails accepted pending
sends once and retires that generation. No dialogue, observation, agreement,
collection, delivery or uncertain world effect is replayed as a retry.

Explicit HTTP 401/403, other nonrecoverable upgrade rejection, wrong/expired CA,
invalid proof/binding, incompatible protocol and invalid local trust/configuration
stop the epoch. The operator must repair the cause and start a fresh service
epoch; repeatedly calling start cannot bypass the terminal state. Private
reason codes do not include exception messages, credentials, requests or URLs.
A local deadline is not falsely labeled an invalid credential, but a peer's
explicit authentication rejection remains terminal. TLS/hostname verification
is never disabled or replaced with a permissive trust store.

Reconnect scheduling is bound under the outbound lock to the retired connection
generation and a still-unauthenticated owner. The deadline is published before
retry intent, and maintenance claims a due retry under the same lock. A delayed callback cannot replace
a newer healthy peer or consume its backoff. Connect, welcome, terminal failure
and close clear obsolete scheduled intent. Stale failures, completions and
observations cannot restore a retired generation's authority.

## Offline evidence and remaining qualification

Before repair, an archived actual Java client stopped after four HTTP 503
upgrade attempts and repeated HTTP 401 and 403 attempts. The isolated candidate
passed pure policy, signed-handshake lifecycle, actual JDK HTTP and actual JDK
TLS checks. Committed regressions additionally exercise a real loopback WebSocket
peer recovering after four 503 responses and require a valid authenticated
welcome, not just another attempted socket.

The existing cancellation, queue, timeout, stale-completion and shutdown suites
must remain green. The entire pinned suite, archive checks and matching artifact
verification are required before this source extension is a qualified offline
checkpoint. Component fixtures use generated dummy keys and synthetic bindings;
none boots Minecraft, contacts a live gateway/model, mutates a world or proves
actual hosted outage recovery. Genuine installed-host qualification and the
separately authorized production upgrade remain unfinished.
