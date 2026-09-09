# Existing-stock supply candidates

The native profession plan includes `supply_candidates` alongside its craft
choice. A missing craft does not imply no useful work: free existing output can
serve another actor's outstanding demand without learning or repeating a recipe.

Candidates allocate observed free stock once across external demands, in expiry
then demand-ID order. Protected reserves, expired demand and self-replenishment
are excluded. Freshness expires at the earlier of demand expiry and 30 seconds
after the inventory observation. Current-store plans attach the recipient and
demand version; actor boot, generation and preference version bind the response.
An explicit refusal of profession work still produces no candidates.
Current-store demand retains the owner relationship: the supplier's own shortage
has already deducted owned stock, must not deduct it again during craft planning,
and is never exposed as a supply candidate. External candidates retain the
recipient's exact demand revision for later acceptance revalidation.

The Lua bridge exposes `planSupplyCurrent(player, itemIds, reserves,
expectedVersion, callback)`. It observes at most 16 explicitly selected item IDs
without requiring a crafting recipe. Only tradeable non-quest backpack/bag stock
is counted, and each item requires an explicit reserve. It shares the existing
single-flight transport and rejects callbacks after actor/session changes.

Successful supply-only callbacks feed `AI_MMO.supply_jobs.consider`. It selects
the first valid external candidate in planner order and retains one expiring
`considering_supply` intention per enrolled actor (at most 50). The record includes
the recipient, item/count, demand/preference revisions, actor generation and
observed reserve. `supply_jobs.current(player)` rechecks tradeable bag stock and
returns a copy; expiry, stock loss, changed body/session and restart invalidate
the intention. It explicitly reports no recipient acceptance or command authority.
The optional scheduler initiates supply planning when `LIVING_WORLD_SUPPLY_POLICY`
contains a JSON array of 1–16 `{ "item_id": 123, "reserve": 5 }` entries. Empty
configuration disables it. It scans at most 32 of 1,200 visible players per tick,
starts at most one request chain every five seconds, requires a confirmed enrolled
bot, and applies a 60-second per-actor cooldown. Each request rereads the saved
preference version; an empty preference clears the intention and declines work.
The native planner remains single-flight. A 25-second timeout releases scheduler
capacity and late preference callbacks cannot start work. Counters distinguish
attempts, validated plan responses, selected intentions, no candidate, preference
declines, failures, timeouts and stale actors. Failed/nil/malformed callbacks are
never counted as successful plans. `supply_scheduler.status()` returns an aggregate
copy with command authority and completion certification false. A fixed-field
aggregate log is emitted once per minute while enabled; counters reset on runtime
restart, contain no identities or chat, and measure attempts rather than unique jobs.
It adds no model calls, chat, travel or inventory writes. The acceptance/dispatch
scheduler and a live selected-intention audit remain unfinished.

`LIVING_WORLD_RECIPE_DEMAND_POLICY` optionally contains an array of up to 16
native recipe spell IDs. Its ongoing observer rotates through enrolled online
bots and publishes one reagent requirement per tick using the existing native
demand bridge. Recipes must be learned and supported by the observed skill;
requirements are for one craft, combining overlapping alternatives by maximum,
not summing them. More than 20 units per reagent or 16 distinct items is unsupported.
The bridge subtracts actual bank-inclusive inventory and publishes satisfied or
unusable targets too, clearing old shortages. This is an explicit replenishment
policy, not proof of a bot's accepted crafting commitment. It creates no stock,
gold, recipes, skills, purchase requests or completed-work evidence. Freshness and
native backpressure still apply; missed samples expire rather than becoming
permanent demand. Empty configuration leaves the observer disabled.

Run `bun run scripts/audit-supply.ts` from the sidecar environment for a read-only
snapshot of configured-cohort session coverage, fresh active demand units and
held actor reservations. It checks current boot, body mapping, generation and
observation age. Output is aggregate only and explicitly leaves job selection,
delivery and earned-sale verification false. Use it to locate an empty-input
bottleneck before dispatch testing; it does not certify the economy.

This is an opportunity list, not a reservation or dispatch queue. Craft and supply
options are alternatives, not permission to execute both against the same stock.
Before accepting work, re-read real bag stacks, actor availability, reservations,
demand and price. Require recipient acceptance, ordinary native movement/trade,
and durable native settlement before counting delivery or payment. Never infer
item provenance or completed trade from these candidates.

Remaining integration: autonomous choice and acceptance, restart-aware scheduling
for offline recipients, native meeting/trade execution and outcome-linked recall.
The focused tests cover allocation, reserve protection, actor binding, stale
observations and self-replenishment. They do not certify a live transaction.
