# Proposed persistent state

Logical records, not assigned SQL migrations. Audit/reuse the existing schemas
before introducing additive tables. Every record has creation/update provenance;
timestamps distinguish occurrence, observation and processing.

| Record | Essential fields and invariants |
| --- | --- |
| Soul identity | Soul ID, synthetic persona provenance, baseline tendencies, explicit revisions; no observed experience synthesized from biography |
| Motivation revision | Soul ID/version, aspirations, concerns, contextual preferences, evidence refs, decision ID, prior version; multiple wants may coexist and uncertainty is explicit |
| Aspiration | ID, owner, free-form desired condition, supporting facts, optional measurable targets, status, review conditions; not an action enum or perpetual permission |
| Relationship revision | Owner soul, counterpart identity, beliefs/trust/affinity/conflicts, supporting episodes, confidence, audience, supersession; directional, not a mutual global score |
| Observation/event | Stable event ID, dedupe key, type, source/boot/generation, actor/target, times, audience, payload/schema version, authority level, expiry; exact human messages retain identity |
| Inbox delivery | Event + soul ID, eligible audience proof, ordered sequence, pending/claimed/considered/deferred status, deadline, attention-policy ref, decision ref, degradation cause |
| Attention policy | Soul/decision/version, covered routine events, wake conditions, mandatory-event exclusions, expiry and bounded review deadline; cannot choose new activities |
| Belief/memory | Layer, fact versus interpretation, source episodes, audience, confidence, freshness, contradiction/supersession links; no inference promoted to observation by repetition |
| Decision | Trigger IDs, snapshot/motivation/plan versions, consulted memory refs, model/prompt versions, typed result, concise rationale, token/cost reservation, timing, reply delivery |
| Activity | ID/owner/version, aspiration refs, purpose, supported steps, target IDs, finite scope, resource/role limits, accepted delegation, progress/termination/review conditions, parent decision |
| Shared commitment | ID/version, proposal, participants with independent decisions, roles, deadlines, resources, withdrawal/absence policy, state; leader cannot invent consent |
| Native lease/action | Activity/version, adapter, exact scope, actor/session generation, nonce, reservation, expiry, cancellation fence, dispatch status |
| Receipt/reconciliation | Action ID, authoritative requested/queued/invited/entered/completed/rejected/unknown state, native event keys, observed times and source; no transport-to-success conversion |
| Refusal context | Soul/motivation version, opportunity fingerprint, relevant fact refs, reconsideration conditions/deadline; no repeated inference for unchanged offer |
| Reflection | Outcome refs, belief/motivation/relationship changes or explicit retention, approving decision, new review point; cannot overwrite historical facts |

## State transitions

- Aspiration: active ↔ deferred; active → satisfied/abandoned. Reopening requires
  a new decision and preserves prior history. Open-ended aspirations need review
  points rather than fictional completion percentages.
- Activity: proposed → approved → active → completed/failed/cancelled/expired;
  active ↔ blocked/suspended through scoped recovery. Unknown native effects
  retain their reconciliation record independently of activity expiry.
- Commitment: proposed → individually accepted → active → fulfilled/withdrawn/
  failed/expired. Partial acceptance is not a formed group.
- Decision: admitted → evaluating → validated or superseded/rejected/failed;
  dispatch and delivered speech are separately tracked consequences.
- Memory: observation and interpretation are distinct; corrections append and
  supersede rather than rewrite the causal record.

## Atomicity and recovery

Lock/version the owning soul. Atomically record validated decision, motivation
updates, plan changes, reservations and an outbox entry. A stale inference can
be retained for audit but cannot overwrite newer beliefs or execute a plan.
Do not claim cross-process exactly-once effects: native idempotency guards and
authoritative reconciliation prevent unsafe replay. Failed delivery retries the
receipt/message under its policy, not the uncertain economic action.

On startup enumerate pending inbox entries, active commitments and unknown
effects. Rebind live actors only after snapshot/session validation; old session
leases stay invalid. Completed native actions can be reconciled by durable
identity and timestamps, never inferred from a currently matching inventory.
No unresolved row may silently freeze a soul forever: show its blocker and
schedule bounded evidence-based reconciliation, without fabricating success.

## Ownership of needs

Native facts say what exists: equipment, money, skills, XP, inventory and accessible
content. The soul interprets whether any of that matters. No hard-coded “low gold
therefore sell” or “level below 80 therefore quest” changes motivation. Deterministic
reservation and legality checks can still reject unaffordable or conflicting plans.
