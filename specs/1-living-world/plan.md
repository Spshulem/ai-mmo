# Living-world implementation plan

Date: 2026-09-04 · Scope: [spec.md](spec.md) · Work: [tasks.md](tasks.md).

## Baseline and technical context

Build on merged PR #4, integration commit `0b91314feb8c9242a6cf904e1206991cde05dd17`; its tree matches reviewed head `e4a8922be33fa413cef46ff68a0f154be58fb13e`. The integration branch is `codex/inspector-mysql-interval`. As checked on this date, `main` does not yet contain the living-population/PR #4 changes. Scope and implementation PRs must preserve that integration base; promotion to `main` is a separate reviewed merge, never a reset or replacement.

Retain Bun/TypeScript/Hono, MySQL, the Eluna/ALE bridge, pinned AzerothCore/Playerbots, and the existing static Inspector. No new service framework, game fork, public repository, or public dashboard is required. Deploy exact committed revisions on operator test host for runtime verification; no local Docker/build/database or live-server restart for this documentation change.

No project constitution or local specification templates were present at the checked locations. This package follows the specification/planning/task skill structures directly. Governing constraints are the user's AGENTS instructions, deterministic Playerbot authority, synthetic disclosure, the existing security model, source-only distribution, and the configured model ceiling. BuildBetter evidence is inapplicable; [E1–E6](spec.md#evidence-and-assumptions) govern product decisions.

## Architecture

```text
durable identity + profile + relationships + current native snapshot
                              |
                   deterministic session planner
                              |
audience-scoped event --> opportunity / optional model proposal
                              |
                 capability + consent + policy checks
                              |
                  durable commitment and action
                              |
                 bounded asynchronous native adapter
                              |
            Playerbots / authoritative WoW mechanics
                              |
              native receipt + observed progress event
                              |
            reconcile plans / memory / private Inspector
```

The model selects or explains a bounded high-level choice. Time-sensitive mechanics, legal target selection, transaction validity, combat, and navigation stay native. A deterministic scheduler still runs when every model endpoint is unavailable. A text goal cannot become executable until its target adapter is certified.

### Shared foundation

1. **Durable work:** MySQL session, commitment, action, receipt, and outbox records with versioned transitions and fenced leases. Reuse the existing activity ledger as a best-effort UI projection; it is not the work queue or transaction journal.
2. **Native evidence and authority:** capability discovery for the exact lockfile pins; authenticated actor/audience envelopes; fresh map/instance/phase and membership context; narrow typed actions; consent derived from actual game events. Persistent native idempotency is mandatory for item/gold effects.
3. **Async bridge:** migrate remaining synchronous calls in `playerbot_program.lua`; bound examined entities, attempted mapping lookups, dispatched work, payload sizes, retry rate, and queue length independently. Never hold game objects across delayed callbacks: re-resolve actor IDs and validate generation/state.
4. **Shared behavior:** normalize existing profile traits into deterministic preferences used by sessions, interactions, program compilation, groups, and markets. Preserve mandatory native autonomous strategies. Full persona comparisons are US7.
5. **Protected budget:** extend the atomic daily ledger with durable per-call reservations, priority admission, and uncertain-result reconciliation. Background spending cannot consume protected human-reply capacity; all priorities and optional RTS still share one cap. No unbounded soul-to-soul model cascade.
6. **Progress-preserving bodies:** reconcile existing soul/character mappings before provisioning. Pin or configure native random-bot maintenance so it cannot overwrite earned level, gear, inventory, or identity. Do not bulk-convert existing characters until a dry run proves ownership and migration behavior.

### Implementation boundaries

New cohesive domain code lives in `sidecar/src/living-world/`; HTTP integration in `sidecar/src/routes/living-world.ts`; native transport in `lua/scripts/living_world.lua`. Existing modules remain entry points where already appropriate, particularly `conversation.ts`, `playerbot-group.ts`, `routes/soul-program.ts`, and `routes/population.ts`. Extend instead of cloning their behavior.

Proposed domain files: `events.ts`, `actions.ts`, `policy.ts`, `sessions.ts`, `goals.ts`, `commitments.ts`, `social.ts`, `dungeons.ts`, `market.ts`, `admission.ts`, and `budget-priority.ts`, with adjacent behavior tests. Native additions are source patches reconstructed by `scripts/setup-playerbots-runtime.sh`; never commit an upstream checkout or game data.

The design and interfaces are detailed in [data-model.md](data-model.md) and [contracts/living-world.md](contracts/living-world.md). Proposed paths do not imply implementations already exist.

## Release slices and dependencies

| Slice | Deliverable | Exit gate |
| --- | --- | --- |
| A — Runtime capability and safety foundation | Verified pin-specific control surface, audience isolation, bounded async transport, durable actions, budget reservations | Privacy, duplicate/crash, stale-generation, timeout, and no-model tests; unsupported capabilities explicitly disabled |
| B — One player with a real evening | Shared policy, stable mapping, schedule, native login/goal progress/logout | US1 at 5–10 test bodies; restart and no fabricated rewards |
| C — Useful conversations and reunion | Grounded requests, accepted commitments, minimal relationship/callback slice | Human request causes a visible action; private speech remains private; same companion recognizes the event next session |
| D — Complete Deadmines evening | Recruit/assemble/enter/recover/loot/return and actual LFG path | Three certified runs plus next-session reunion; no operator repair during measured runs |
| E — Visible styles and community | Paired persona comparison, guild membership/recruitment/routines, Inspector explanations | Opposite behavior fixtures and native guild/relationship continuity |
| F — Real player market | Gather/craft/direct-sale, then Auction House listing/settlement and real delivery | Balanced native transactions and retry/crash fault suite |
| G — Busy realm and certification | Population placement, fair admission, whole-system tuning and overnight report | Incremental 50/100/250/500/1,000-body gates, then final 24-hour highest-tier certification |

Slices A and F should be split into smaller reviewable PRs at the native/sidecar boundary. Each PR includes its focused tests, migration compatibility, feature-off behavior, and rollout notes. A successful source review or healthy endpoint never substitutes for a slice's game acceptance.

MVP: slices A–D, including the minimal US3 reunion work and early US7 behavior policy. Full guild administration, the market, and 1,000-body certification need not delay the first credible evening demo. US6's basic admission is needed in B; its distribution and load work completes in G.

## Capacity, quality, and cost gates

Numeric gates are initial engineering targets and may be tightened with evidence; changes require a recorded rationale, never silent relaxation to obtain a pass.

- Establish a 50-body baseline with exact config/pins and comparable active content. For each subsequent tier run a 15-minute warm-up and at least 60 minutes of measured load with an actual human client.
- Candidate tick target: p95 ≤100 ms and p99 ≤200 ms; both also ≤20% worse than the accepted 50-body baseline. If the baseline itself misses the absolute target, fix it before ramping.
- Human directed-response target: p95 ≤15 seconds when model capacity is available; deterministic delivery acknowledgements and admission work age p95 ≤2 seconds. Slow provider time is separately measured.
- No continually growing work queue, no duplicate active mappings or resource effects, <5% unintended five-minute stalls, and no safety-based demotion of active protected parties/trades.
- Native online bodies must meet the tier target throughout the measured concurrency window; warm-up, intentional churn, and failure injection are separate intervals. A realm with 1,000 stored souls and 50 bodies passes only the 50-body tier.
- Memory after warm-up should remain within 10% over the one-hour tier sample and within 20% over the final 24-hour run, absent explained caches. Record resident memory, I/O, DB load, worker queues, and world-thread timing. Many host cores do not eliminate a single-world-thread bottleneck.
- Run within the user-approved shared $10/UTC-day model cap. Initial proposed protected allocation: 70% human interactions, 20% accepted group/action negotiation, 10% background. Higher priorities may use lower-priority remainder; lower priorities cannot borrow protected capacity. All sums remain inside the global cap; allocations are tunable, not separate budgets.
- Billable timeouts, missing usage, parse failures, cancellations, crashes, and midnight rollover must preserve reservations until a conservative settlement or provider reconciliation. Record actual model/version/pricing inputs; never claim that 1,000 continuously conversing agents fit the cap.

The existing soak measures endpoint continuity and a bounded Inspector list. Replace online-count inference with native aggregate counts, and add progress, commitments, dungeon/market results, idle classifications, chat delivery, and provider-cost evidence. The final report names the highest certified tier and unresolved gates.

## Rollout and rollback

September 7 extension: [community outcomes](community-outcomes.md) and T088–T095
add collaboration episodes, independent profession goals, earned gear/service
outcomes, one certified raid, PvP cohort evaluation and persistent hourly evidence.
Keep the current runtime; research projects supply design patterns, not another
simulation stack. Reuse S2/S3/S5 capability spikes and existing action/memory
contracts. Recovery capacity precedes expansion; complete native economic effects
and bot-only group acceptance before claiming a thriving community.

- Additive migrations only; allocate versions after the current `024` with ordering recorded in [data-model.md](data-model.md). Dry-run provisioning and review existing mappings before apply. Back up affected state using the operator's existing private process.
- Feature gates default off for session/admission control, action conversations, social automation, dungeon orchestration, and native market. Legacy property economy and RTS remain opt-in.
- First enable for an explicit small test cohort. Native admission must arbitrate with the existing random-bot manager so two systems cannot repeatedly log the same character in/out.
- Deploy compatible read paths before enabling new writers; record exact sidecar SHA, Lua/native patch version, migrations, effective limits, and runtime pins.
- Rollback pauses new plans, advertisements, and admissions, reconciles in-flight work, and leaves active Playerbot mechanics running. Irreversible/uncertain economic work is quarantined, never automatically replayed/refunded. Drain idle leases; do not drop state or mass-logout human parties.
- Only after a controlled compatibility check may the operator roll back binaries. If old code cannot safely interpret in-flight work, use feature-off forward repair rather than destructive schema rollback.

## Constitution and readiness check

Pre-design and post-design checks pass for scope: existing project preserved; no new platform; no local heavy compute; model output untrusted; game remains authoritative; source-only publication; private operator UI; no automatic production changes. No new agent-context file is needed because no new framework is introduced.

Product decisions are resolved through documented defaults. Native feature support and measured capacity remain bounded research/implementation gates in [research.md](research.md), with explicit safe outcomes when unavailable. They are not reasons to pretend later capabilities already work.
