# Implementation plan

2026-09-13: Follow the [decision-authority migration plan](decision-authority/plan.md)
and [ordered tasks](decision-authority/tasks.md) for new work. Earlier S1–S5
mechanisms remain reusable foundations, but native/keyword goal selection and
deterministic social acceptance are superseded by explicit soul approval.

Keep the current Playerbots/Eluna body and TypeScript sidecar. Extract the runtime principles into a realm-scoped runtime; do not import the personal daemon, desktop integrations or personal memories. Existing conversation memory and soul_action infrastructure remain migration inputs, not proof of a unified agent.

S1: Intercept explicit duel requests in the native bridge before persona generation. Use current actor references, matching map/instance/phase, distance, combat/death checks and native spell 7266. Never force player consent. Reserve one per-soul durable intent before dispatch, and never replay an ambiguous reservation. Event9 is request evidence, event10 start, event11 end. Record terminal episodes for private later recall. Default gate off until deployment tests pass.

S2: Generalize the commitment owner to invite/follow/trade/queue and expose read-only inspector state. Typed working awareness supplied to chat; current user corrections precede previous generated statements. Preserve separate transcript audiences.

S3: Add three-tier memory records and consolidation jobs with promotion/demotion, provenance, correction protection, contradictions and bounded retrieval. Separate observed episodes from hypothetical/fictional persona material. Migrate, do not erase, existing memories.

S4: Add deterministic scrutiny gates and bounded model scrutiny for uncertain goals; outcome feedback evaluates execution, social fit and resource cost independently. Simulation/replay before live activation.

S5: Bounded specialist registry with tool allowlists, reuse, quality retirement, depth/breadth limits and per-realm quotas. Share templates/skills, never private episodes. Load replay at1000 identities; no automatic population expansion.

Native world restart requires no connected humans or explicit maintenance approval. Sidecar schema migration must precede a compatible deployment. Preserve consumed PvP marker and pending native build from prior work; neither belongs to this feature activation.
