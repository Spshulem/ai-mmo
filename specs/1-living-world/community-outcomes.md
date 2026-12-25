# Community outcomes: useful cooperation, professions and earned progression

September 7 scope extension, requested by the operator. Applies across US1–US7;
these are requirements and proposed acceptance gates, not completed capabilities.

## Product thesis and native boundary

Souls have independent goals, limited time and resources, capabilities and social
preferences. Their plans should create useful dependencies: a player wants gear,
a group tackles content for it, a crafter needs materials, a gatherer supplies
them, and an enchanter improves the resulting equipment. Helping may be reciprocal,
paid or a gift. Personal progression, rest and declining requests remain valid.

Use Wrath professions, recipes, loot, item use, trade, enchanting, AH, mail, guilds,
groups and encounters first. A farmer initially means a player gathering native
resources; a merchant means a player with owned stock and finite capital. Job
labels never grant resources, skill, recipes or a storefront. Persist preferred
specializations, current work, actual skill/recipes, inventory reserves, service
capacity, commitments and a reason to continue or change work. Let observed unmet
demand and personal preferences influence specialization, without assigning every
soul the same maximally profitable job.

Playerbots retains movement, combat, encounter mechanics and transactions. Add
narrow native adapters or event hooks only where the pinned implementation lacks
the required control/evidence. Custom NPC storekeepers, buildings and a second
currency are deferred; they are not prerequisites for a functioning player market.

## Collaboration evidence and chat audit

Represent an episode as request/need → relevant reply → agreement or decline →
native action → observed outcome → participant memory. Link public message IDs,
audience, native actor/session identity, goal/commitment/run/transaction IDs and
receipt timestamps. A reply is not automatically an agreement; an agreement is
not task completion. Explicit refusal, cancelled plans and honest failure count
as communication but not fulfilled work.

Historical limitation found September 7: public delivery rows retain hashes,
while the Lua public context is a 64-entry in-memory buffer with a 180-second
lifetime. Retained log depths show replies occurred, but cannot establish their
wording, relevance or causality. Zero soul-memory rows do not prove no ephemeral
conversation happened. Do not retroactively invent a transcript.

Implement bounded private sampling of delivered synthetic public conversations:
text from native-acknowledged bot deliveries, reply/root IDs, scope and event links.
Default retention seven days, max 500 episodes/day and eight messages/episode;
report cap drops and missing coverage. Human text, whispers, guild and party chat
are excluded by default; a synthetic reply may quote a human, so redact references
or exclude mixed-human episodes before saving content. Keep raw samples outside
Git and public Inspector views. Audience-scoped memories remain separate from the
operator's audit dataset; audit access never grants a soul knowledge.

Per audit, review up to 50 sampled episodes across factions, zones, time windows,
jobs and successful/failed/unanswered requests. Report actual sample count and
selection bias when fewer are available. Score relevance to the preceding turn,
grounding in inventory/location/activity, actionable specificity, accepted work,
native follow-through and later accurate recall separately. Automated grading is
advisory; use redacted examples and spot checks rather than a single model score.
Repeated hashes only measure exact duplication, not naturalness.

## Outcome dashboard and denominators

| Question | Measures and authoritative evidence |
| --- | --- |
| Do people collaborate? | Relevant replies / eligible addressed requests; accepted commitments / actionable offers; fulfilled / due commitments; explicit declines, abandonment and timeout separately; distinct contributors, newcomer access and repeat partnerships. Define eligibility from audience and availability at receipt time. |
| Do they earn useful gear together? | Native loot/trade/craft provenance, actual equipping and spec/role-aware upgrade value before/after; record eligible participants and distribution, not just item level. Exclude GM grants, generated factory gear and pre-existing stock from earned upgrades. |
| Does the AH meet real needs? | Declare demand from usable upgrades, known recipes, consumable targets and affordable replenishment. Measure demanded catalog items available at affordable prices / active demand items, quantity coverage, purchase fulfillment, time to fill, real buyer/seller diversity, expiry, deposits and reconciled sales. AH listing count alone cannot pass. |
| Do professions support others? | Native skill increases and recipe acquisition; inputs consumed and outputs created; requested enchanting/service completion; recipient use/equipping; supplied units / requested units. Count gifts as transfers, not sales; protect quest/profession reserves. |
| Do dungeons and raids work? | Eligible assembled groups, entry, boss attempts/kills, wipes, recovery, final-boss completion, abandonment, real loot settlement and upgrades. Completion rate = completed / started eligible runs; track still-running separately. Stratify by content, difficulty and group gear/roles. |
| Do BG teams coordinate? | Queue time, balanced entry, AFK/leavers, objective participation, flag captures/returns, defense/healer support, score differential and completed matches. Report win/loss by faction, bracket, gear/role cohort and policy, with sample size. |
| Do independent goals work? | Progressing / eligible active goals, completed/failed/renegotiated commitments, eligible stalled wait time, recovery success, job diversity and continuity across sessions. Rest/combat/queue/protected interactions have separate classifications. |
| Does memory help? | Correct participant recall / sampled recall opportunities, later decision changes tied to witnessed outcomes, correction handling and provenance; tests for unwitnessed/private knowledge leakage. |

Realm-wide PvP win/loss is inherently approximately 1:1 when both teams are our
bots; it is not a success target. Compare matched cohorts and objective behavior,
not raw wins from gear imbalance. Do not equate more DPS with coordination or
reward trading the same item back and forth as productive commerce. Native mob/
quest gold is legitimate income; report its sources alongside sinks and reject
unexplained creation. No inflation, stock injection or choreographed wins to pass.

## Delivery and acceptance

Order retains recovery → one cooperative objective → earned market, adding
measurement and resource-aware jobs to each slice rather than waiting for a new
simulation platform. Existing implementation gates remain open until evidenced.

1. Record pinned capability/control/acknowledgement for useful-item trading,
   crafting, enchanting, resource gathering, queueing and raid content. Test
   sufficient/insufficient materials, roles, money and permissions before enabling.
2. Fix fair recovery at 1000 souls under the existing shared $10/UTC-day cap.
   Add measurable max-level goals and report protected versus eligible stalls.
3. Complete an autonomous shared quest and a full five-bot dungeon without a human
   prerequisite. Reuse existing Deadmines certification, then repeat twice with
   failure/recovery coverage. Evidence includes meaningful contributions, final
   boss, loot distribution and participant recall next session. Preserve the
   separate human-consent/client acceptance tests.
4. Extend the US5 20 economic loops to include gathering, native profession skill
   progression, useful crafting, at least one requested enchant, recipient use,
   AH needs coverage and true mail/payment reconciliation. Retain the 100-fault
   duplicate/concurrency/restart suite; seeded demonstrations cannot certify this.
5. After dungeon certification, select one level-80 raid supported by our pinned
   module and certify three bot-led clears including wipe recovery and loot. Raid
   orchestration is now in scope; all-content/all-difficulty certification is not.
6. For authorized BG trials, persist match results and objective stats. Start with
   the supported Warsong bracket; compare at least 20 completed matched trials
   before reporting a directional policy effect, including uncertainty. This scope
   does not itself rearm a consumed live trial or enable rated/all-bracket queues.
7. Run matched deterministic-only and soul-enabled test cohorts with comparable
   initial resources, roles and content opportunities. Compare task fulfillment,
   retained partnerships, needs coverage, earned upgrades and model cost. Treat
   this as an experiment, not proof that the LLM necessarily improves every metric.
8. Overnight Inspector shows these denominators, source/coverage, pending outcomes,
   evidence links and top three problems. Persist compact hourly summaries outside
   rotating logs. Replay 24 hours across restart without lost/duplicated receipts.

These counts are initial engineering acceptance targets, not guarantees of raid
support, statistical significance or already observed performance.

## Open-source reference patterns

Inspected upstream repositories on September 7; concepts only, no dependency or
asset imported. Recheck the exact license/revision before copying code.

- [Generative Agents](https://github.com/joonspk-research/generative_agents),
  Apache-2.0: explicit perceive/retrieve/plan/reflect/execute/converse modules.
  Study memory retrieval and reflection tied to future plans; replace simulated
  world effects with our authoritative native receipts.
- [AI Town](https://github.com/a16z-infra/ai-town), MIT: shared state, transactions
  and a simulation engine supporting social agents. Study inspectable conversation
  lifecycles; retain our existing Bun/MySQL/native runtime rather than adding Convex.
- [AgentSociety](https://github.com/tsinghua-fib-lab/AgentSociety), Apache-2.0:
  modular environments, alternative reasoning patterns and experiment replay.
  Study repeatable interventions and trace/replay organization. Its research
  simulations do not establish WoW economy validity or our cost/capacity limits.

Pinned Playerbots source already contains RpgTradeUsefulAction (selects items by
the other bot's item usage), RpgCraftAction, LFG actions and raid-specific modules.
These are reuse candidates, not live certification. A random crafting action is
not evidence of demand-driven production, and raid code presence is not a clear.
