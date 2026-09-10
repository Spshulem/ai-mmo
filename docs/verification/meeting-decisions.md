# Meeting decisions: explicit refusal

The native offer bridge can publish `meet` or `decline` for its own actor.
The authenticated rendezvous evidence route records either decision against the
configured exact trial, native session, peer and immutable proposal terms.
Publishing evidence is not acceptance, reservation release or movement.

`POST /living-world/native/rendezvous/decline` takes the existing commitment
operation contract with `action: "decline"`. The operation references a fresh,
independently recorded refusal from that actor. The commitment store allows this
transition only while proposed, journals it and releases that proposal's reserved
participants atomically. Accepted, executing and indeterminate agreements cannot
be cancelled by this endpoint. Their existing recovery requirements still apply.

A refusal need not prove travel eligibility. A positive offer still must, and
all acceptance and dispatch verifiers default to requiring `meet`. Neither an
old refusal retry nor a model-supplied boolean renews consent or authorizes work.
The refusal bridge samples the actor's native position getters directly and
reports `eligible: false`; it does not call the movement-readiness helper. This
allows refusal during protected work or from another map. The proposal's meeting
coordinates remain terms, not an assertion that the actor can reach that spawn.

Coverage: native evidence and authority tests check stale evidence, wrong actor,
meet/decline substitution and acknowledgement-only retries. Transport tests check
authentication, exact scope and routing to the mandatory durable verifier. Lua
tests check actor-scoped publication, unavailable actors and positive-offer
rejection. These are test-double checks, not a live refused meeting.

The game-side `rendezvous_agreement.decline(player, peer, expected, version,
callback)` publishes the actor's refusal, rechecks native identity and then
requests that exact proposal revision's decline. It reports success only from
the durable store's matching declined revision. Duplicate callbacks, timeout,
changed actors and uncertain replies do not dispatch or infer cancellation.

Remaining: autonomous per-actor choice and proposal discovery must call this
controller; this change does not invent either actor's decision. The configured
positive-only trial runner remains unchanged, and no live trial is enabled.
