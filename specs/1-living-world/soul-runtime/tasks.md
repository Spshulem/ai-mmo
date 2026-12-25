# Delivery tasks

2026-09-13: The [decision-authority backlog](decision-authority/tasks.md) is the
current cross-system implementation order. Checkmarks below describe earlier
deliveries only; they do not mark the new soul-authority requirements complete.

- [x] S0 Scope user failures, thesis mapping, measurable outcomes and rollout boundaries.
- [x] S1a Write regression tests for explicit/cancelled/ambiguous requests and no-replay transitions.
- [x] S1b Implement durable per-soul duel commitment and native receipt projection.
- [x] S1c Integrate native duel request, fresh awareness, correction-safe replies and ambient suppression.
- [x] S1d Test on operator test host; publication review and PR update.
- [ ] S1e Deploy gated slice; verify consent, duel start/end and cross-session recall live.
- [ ] S2 Generalize shared attention/commitment arbiter and authenticated Inspector.
  - [x] Targeted human /say ingestion and native present-state activity replies (no objective or farming claims).
  - [ ] Persistent cross-channel obligations, actual objective/progress snapshots and Inspector UI.
- [ ] S3 Three-tier memory lifecycle, provenance, protected corrections and migration.
- [ ] S4 Adaptive scrutiny, needs/preferences and outcome-quality feedback.
- [ ] S5 Bounded specialization/retirement plus1000-identity replay and budget proof.

Each unchecked milestone is unfinished, not implicitly delivered by its design.

operator test host evidence:173 sidecar tests, typecheck and Lua suite pass. Isolated
MySQL replay:100 concurrent duplicate claims dispatch once;20 competing intents
blocked;100 duplicate completion receipts project one episode; fresh route cannot
redispatch. This is not client-observed gameplay evidence.
