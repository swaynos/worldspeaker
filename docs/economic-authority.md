# Economic authority leases

This is source-only engineering. The private SMP still runs the earlier
conversational packages with exchanges disabled. This change does not enable
exchanges, change world effects or journal/receipt semantics, settle paid
obligations, or authorize Minecraft automation.

## Immutable prices are not permission

`ExchangeEconomy.Snapshot` is immutable economic data. Its private values and
eligibility flags receive a deterministic fingerprint when the data is decoded
on the operator worker, not on the Minecraft tick thread. A snapshot is not an
execution capability, even if its catalogue identifier matches an old agreement.

Only the owning server-thread `ExchangeEconomy` can issue a `Proof`. That proof
has a service-local generation and identity distinct from its underlying prices.
A healthy, strictly newer refresh of unchanged data preserves the current proof,
so ordinary long conversations do not expire merely because a poll completed.
Before adopting any refresh, the owner expires the previous lease. An elapsed
gap, failed read, clock reversal, out-of-order result, policy replacement or close
revokes that proof permanently. Returning to identical prices or reusing the same
Java snapshot object cannot revive it. Another authority owner cannot use it.

The existing five-second authority freshness window is retained; it is not an
agreement lifetime or bargaining band. Freshness begins when the worker requests
the manifest, not when the operator finishes calculating it. A slow response
cannot acquire an additional freshness allowance on completion.

Prepared unpaid plans and their final binding carry the exact current proof.
The policy checks the proof again before effects. Offering observations/reviews
also retain their original proof, so an outage followed by the same catalogue
cannot silently revive an inspected selection or attach an old draft to it.
After that boundary, the player must establish fresh context and an agreement.

## Conflicts and finite resources

The owner remembers a bounded fingerprint for each observed revision throughout
its service epoch. Contradictory prices or direction rules for one revision
quarantine that revision even across availability gaps and other conflicts.
It does not guess which conflicting payload is correct. Fingerprints do not
constitute independent attestation of the operator's first payload; the existing
private operator/configuration trust boundary still applies.

At most 1,024 revision fingerprints are retained per epoch. This implementation
resource bound is not an economic requirement. Reaching it stops new economic
authority instead of evicting old conflict evidence. Investigate an exhausted or
conflicted owner; do not automatically restart it to hide a fault or erase an
obligation. Runtime epochs do not replace durable transaction records.

## Operator selection versus Minecraft adoption

Discord's private operator endpoint can confirm only its own catalogue selection,
configuration save or rollback. Its responses explicitly say that Minecraft
adoption is unconfirmed. No operator acknowledgement grants an economic effect.
The distinction also applies to policy changes that do not rebuild the catalogue.

The existing console-only `wsobligations` report now includes the Minecraft
owner's actual economic state, adopted context and local lease generation. It
never includes prices. `ACTIVE` describes the proof current at that server-thread
inspection; `STALE`, `UNAVAILABLE`, conflict, limit and closed states do not
permit new payment. The generation is local to that owner, not a durable/global
transaction identity. Neither the console report nor an earlier administrative
response substitutes for revalidation immediately before an effect.

A live authenticated bridge exposing this adopted state through Discord remains
separate work; the operator does not pretend it has that confirmation today.

## Verification and remaining boundary

`EconomicAuthorityLeaseTest` reproduces six prior revocation defects and covers
healthy refreshes, owner isolation, immutable data, bounded conflict history,
shutdown, effective status and request-start freshness. Fake-container tests
cover invalidated observations and refusal to bind a prepared unpaid agreement
to a replacement proof without changing items. The actual private operator and
mutual-TLS administrative fixture check the operator/adoption wording distinction.
These are offline checks, not a real Minecraft crash or gameplay demonstration.

Paid-obligation recovery still requires the existing current-catalogue path.
This extension deliberately does not broaden recovery permissions or rewrite
historical evidence. Complete historical commitment proof and the required
restored-world drills before changing journal/receipt handling. Never use a
new economic lease as evidence that an old payment or reward actually occurred.
