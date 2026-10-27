# Research and architecture decisions

Date: 2026-09-04. Sources inspected at the PR #4 integration tree. Runtime behavior was not exercised in this scoping change.

## Baseline findings

| Existing source | What exists | Gap this scope addresses |
| --- | --- | --- |
| `sidecar/src/living-population.ts`, `sql/ai_mmo/022_living_player_population.sql` | Profiles, schedules as data, tier policy | Real scheduling, persistent session goals, admission actuator |
| `sidecar/scripts/scale-living-population.ts`, `materialize-adventurers.ts` in the same directory | Zero-model identity expansion; separate adventurer materialization | Scale seeds are not adventurers/mapped characters; explicit safe promotion and stable bodies needed |
| `lua/scripts/living_population.lua` | Online reporting; four successful report changes per tick | Mapping cache misses bypass the report counter; bound attempts/scans independently; evaluate actual schedule |
| `lua/scripts/playerbot_program.lua` | Strategy application, restart/recompile hooks | Remaining synchronous HTTP; named objectives still need target-specific native actions |
| `sidecar/src/conversation.ts`, `routes/soul-observe.ts` | Persistent memory and observations | Directed-message eavesdropping lacks enforced audience; map-only proximity lacks instance/phase proof |
| `sidecar/src/routes/soul-interaction.ts`, `routes/soul-program.ts` | Soul social exchange, program compilation | Fantasy-only instructions conflict with player profiles; compiler does not share normalized profile policy |
| `sidecar/src/playerbot-group.ts`, `lua/scripts/playerbot_group.lua` | Human-directed bounded group actions | Bot senders rejected by existing adapter; party fill is not queue submission; no durable full run |
| `sql/ai_mmo/001_init_schema.sql`, `010_soul_memory.sql` in the same directory | Communities, memberships, directional relationships, memories | Attributable social updates and actual native guild mapping |
| `sidecar/src/routes/economy.ts`, `lua/scripts/economy.lua` | Separate property/commission prototype, off by default | Native player market missing; commission delivery unwired; ambiguous payment/refund boundary unsuitable |
| `sidecar/src/model-budget.ts`, `llm.ts` in the same directory | Atomic daily guard; missing-usage settlement conservatively charged | Durable per-call identity, priority headroom, uncertain billable error reconciliation |
| `sidecar/src/activity.ts`, `scripts/population-soak.ts` under `sidecar/` | Best-effort event feed and API-continuity probe | Authoritative action journal; gameplay proof; online counter must not use Inspector's capped list |

These findings were independently cross-checked in two bounded read-only research passes: social/dungeon integration and population/economy/cost. Their outputs informed this design; they do not certify the live realm.

## Decisions

### D1 — Keep the current project and native body

Decision: extend the merged integration line and reuse Playerbots mechanics. Rationale: E4/E6 favor building on working scaffolding. Alternative: another repo, replacement client, or LLM-driven per-frame controller; unnecessary for the seven experiences and would split state/control.

### D2 — Separate plan truth, game truth, and presentation

Decision: sidecar owns intent/session/commitments; native game owns actual membership, position, inventory, money, quests, and encounter progress; Inspector shows a projection. Rationale: E3 requires inspectable real consequences. Alternative: using best-effort `soul_activity_event` or generated dialogue as completion proof; both permit missing or invented outcomes.

### D3 — Stable native characters with explicit admission

Decision: reconcile existing mappings and attach durable souls to stable native bodies with controllable schedules and safe maintenance settings. Rationale: E1/E2 require continuity. Alternatives: rotating a soul across random bodies, or treating seeded identities as online population; both lose identity or misstate capacity. Whether the pin supports safe random-bot persistence or requires dedicated bot accounts is resolved by spike S1 before migration.

### D4 — One perception boundary before social expansion

Decision: native-authenticated audience envelopes gate memory, callbacks, and opportunities; public and private speech have different visibility rules. Rationale: E3's observation-based callbacks must be genuinely observed. Alternative: prompt-only “don't leak” instructions or map-only eavesdropping; insufficient for whispers and separate instances.

### D5 — Deterministic preferences with sparse model decisions

Decision: shared explicit playstyle policy drives common choices, with budget-admitted models for ambiguity, meaningful negotiation, and speech. Rationale: E2/E5 need coherent variety under a small cost cap. Alternative: a model call per soul per tick/session step; expensive and introduces avoidable latency. No demographic stereotypes or forced RP.

### D6 — Capability-gated dungeon and market adapters

Decision: use typed native commands with real preconditions and observable receipts; unsupported actions stay unavailable. Rationale: E3/E4 require full dungeons and honest trade. Alternative: arbitrary chat-command strings, direct database inventory mutations, or optimistic refunds after timeout; cannot safely establish authority or prevent duplicate effects.

### D7 — Certify increasing concurrency

Decision: ramp 50/100/250/500/1,000 actual bodies with native counters and content load. Rationale: E1/E5 require a thriving, affordable world. Alternatives: extrapolating from identities or adding host cores without profiling world-thread work; not reliable capacity evidence. If 1,000 fails, retain the last certified tier and address measured hotspots before another promotion.

## Pinned-runtime capability spikes

Use `runtime/playerbots.lock` unchanged initially: AzerothCore `3258e4c78284076445843fd85e21e506dc10dd38`, Playerbots `da3237fa78549685c2531a5723503883da1b45b1`, ALE `7a6ec6e870973a5e1804216f524f05408ccb27b8`, AH-bot `a680cc1c98290713e9b3d3289544af78e5186dc1`.

Each spike must output a capability row: exact pin/patch, command/event, permission, preconditions, authoritative acknowledgement, retry/idempotency, test evidence, and unsupported fallback. Keep resulting evidence in `docs/verification/living-world-capabilities.md` (planned).

| Spike | Owner workstream | Question and exit | Safe unsupported outcome |
| --- | --- | --- | --- |
| S1 | Native foundation / sessions | Login/logout ownership, stable soul/body mapping, randomization/maintenance control, current-world snapshot | No automated admission or bulk migration; keep current mapped cohort |
| S2 | Sessions / behavior | Supported quest IDs, travel targets, actual progress/completion; instance/phase and audience snapshots | Offer only certified goal/action kinds; descriptive goals clearly labeled |
| S3 | Groups / dungeons | Bot-led group authority, role eligibility, specific queueing, instance entry, boss/loot/wipe/reconnect events | Human-led physical-entry slice can pass independently; autonomous/LFG gates remain open |
| S4 | Social | Native guild create/invite/accept/leave permissions and roster observation | Relationships/reunion available; guild automation disabled |
| S5 | Market | Gather/craft/trade/AH/mail capabilities, native transaction boundary, durable effect deduplication | Read-only snapshots/offers only; no spending or promised delivery |

An unavailable upstream feature leads to a narrow, tested source patch or a disabled action, not an unreviewed runtime upgrade. Any pin update is its own compatibility PR with existing chat/group regressions.

## Primary references

The upstream [Playerbot command reference](https://github.com/mod-playerbots/mod-playerbots/wiki/Playerbot-Commands) distinguishes party filling from other commands and describes differing random/alt-bot behavior. It is current documentation, not proof that every operation exists or behaves identically at our pin.

The upstream [AH-bot project](https://github.com/azerothcore/mod-ah-bot) supplies a separate auction-population mechanism. Its configured liquidity must be distinguished from goods actually produced and sold by persistent souls.

Local architectural evidence and E1–E6 drive the scope. Open implementation uncertainties are explicitly owned spikes with safe fallback; no product clarification or new technology choice is being left unresolved.
