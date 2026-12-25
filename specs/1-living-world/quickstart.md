# Implementation acceptance and demo protocol

This is the verification design for the scoped feature. New living-world commands, routes, flags, migrations, and panels are not available yet. Use the existing [installation guide](../../docs/INSTALL.md) for today's system. Do not paste future commands into the live realm or treat this document as a deployment record.

## Preparation

1. Work from a branch containing the verified PR #4 integration baseline and this scope. Record exact commit, native pins/patches, schema versions, effective settings, and baseline client behavior.
2. Use an operator-provisioned test host for native builds, databases, containers, load tests, and game acceptance. Prefer a separate test realm/cohort with your lawfully obtained game data; never create a duplicate live worldserver against the same character database. Keep any existing live realm intact until a scoped rollout is authorized. No particular hostname, cloud provider or private network is required; follow the repository installation guide and supply your own environment configuration.
3. Provision an explicit 5–10-body cohort with stable mappings, supported level/class/roles, varied personas, real schedule windows, and known starting resources. Seed deterministic fixtures without model calls; record operator-supplied setup separately from earned progress.
4. Start with new feature gates off. Confirm existing login, directed whisper delivery, manual group control, migrations, and private Inspector. Enable only the capability-certified features for the test cohort.
5. Use a separate private artifact destination for native logs, human chat, actor IDs, and provider records. Commit sanitized summaries only. Run the existing publication scanner before including any evidence files.

## Planned verification harness

T024/T058 implement `scripts/verify-living-world.sh`. Its contract should support explicit scenario selection, test-realm identity, exact revision, private evidence destination, and dry-run by default. Mutating scenarios require an explicit execute switch and verified test-target identity. No scenario may create unrestricted GM permissions or modify the current realm implicitly.

Scenario names: `sessions`, `conversation`, `reunion`, `dungeon`, `lfg`, `playstyles`, `guild`, `market`, `population`, and `evening`. The harness emits structured pass/fail/pending results with receipt IDs and links to native/client evidence. It may automate deterministic fixtures and collect observations; it cannot auto-certify a human-client gate from an HTTP 200.

Existing `scripts/verify-playerbot-group-dungeon.sh`, `scripts/verify-soul-demo.sh`, and `sidecar/scripts/population-soak.ts` are extended rather than replaced blindly. Before adding runnable instructions, inspect their current argument contracts and preserve existing behavior.

## The first convincing evening

1. **Arrive:** log a human into Westfall. Observe actual session goals, travel, questing, and suitable available bodies. Planned rest is allowed; unexplained mass idleness is not.
2. **Ask:** request a Deadmines group in the appropriate public channel. Capture the real delivery. Eligible souls respond; a time-constrained actor declines or negotiates. Ask an ambiguous request separately and verify clarification rather than wrong execution.
3. **Commit:** accept the agreed plan. Inspect one commitment per participant, native role eligibility, and the difference between accepted and actually assembled. Send a competing invitation and prove it cannot double-book an actor.
4. **Assemble:** watch actual movement/preparation and game membership. Follow the certified physical entrance or Dungeon Finder path; record them distinctly. A human retains control of their own character and confirms relevant actions.
5. **Recover:** during the recovery run, use a predeclared safe wipe/disconnect fixture. Observe grace, regrouping/replacement, and native lockout reconciliation. Do not manually repair the measured run with GM commands.
6. **Finish:** record the final boss, actual loot and recipients, run completion, and a context-grounded follow-up. No outcome may be inferred solely from generated dialogue or dungeon map presence.
7. **Return:** end the session gracefully, restart the sidecar in the isolated test environment, and begin the next session. The same character recognizes a witnessed event and may invite a suitable previous companion.
8. **Contrast:** show paired personas faced with comparable opportunities and the actions they took. Explain the event → policy/optional model proposal → accepted plan → native outcome chain in the Inspector.

Complete three Deadmines runs as specified in SC-04, not one lucky attempt. The reunion can use a controlled test clock for deterministic fixtures; the final overnight acceptance must include actual elapsed time.

## Independent gates

| Gate | Required evidence |
| --- | --- |
| Sessions | Ten schedule/recovery fixtures; stable native identity/resources; unsupported goals disabled |
| Conversation/privacy | Twenty requests, honest agreement/decline timing, actual delivery and action receipts; zero whisper/instance/group audience leaks |
| Reunion/guild | Ten correct witnessed-event recalls; non-witness negative tests; native guild roster and permission/restart checks |
| Dungeon/LFG | Three final-boss/loot outcomes and recovery evidence; separate queue submission/proposal/entry proof |
| Playstyle | Twenty comparable opportunities per pair; ≥70% intended directional differences; no-model and restart consistency |
| Market | Twenty native production/sale/delivery loops; 100 fault cases; balanced gold/items/fees, no uncertain automatic refunds |
| Capacity | Real concurrent-body aggregates at each tier; world tick, client latency, queue, memory, progress and idle classifications |
| Cost | Reserved/settled/uncertain spend by UTC day and priority; provider reconciliation; no-model period with continued native play |

## Overnight and scale acceptance

Advance 50 → 100 → 250 → 500 → 1,000 only after the [plan's numeric gates](plan.md#capacity-quality-and-cost-gates) pass. Use the same declared content mix and model ceiling, with both ordinary play and active dungeon/economy load. Stop a failing ramp; do not restart an identical failing scan or grow the live population automatically.

At the highest passing tier, run a final 24-hour test spanning UTC midnight, a controlled sidecar restart, human login/whisper/group probes, a bounded synthetic activity cycle, and a forced no-model period. Distinguish load-driver failures from world/sidecar failures. A long-running process or unfinished output is pending, not a passed soak.

The overnight Inspector summary must show: actual peak/typical online and progressing bodies; completed/failed/unfinished sessions and commitments; groups, boss completions, and real trades; observed social callbacks; purposeful activity versus stuck time; delivered messages and response latency; budget by priority/day with uncertainty; and links to the supporting events. “Nothing happened” and missing evidence must remain visible rather than being filled with generated anecdotes.

## Release report and rollback check

Record each requirement as passed/failed/pending/unsupported with exact SHA and evidence. Report the highest certified concurrency and actual model cost separately from configured limits. Preserve the distinction between internal estimated/reserved costs and provider-confirmed charges.

Pause new automation, let native bodies continue safe existing work, reconcile in-flight effects, and drain eligible idle sessions. Verify repeated pause/restart cannot duplicate trades, abandon protected human parties, or erase progress. Keep additive schema and journals until all dependent work is safely settled.

The RTS can be demonstrated afterward if separately enabled and accepted; it is not required to prove the core living-world experience.
