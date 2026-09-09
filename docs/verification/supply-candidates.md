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
No timer or chat message is introduced: callers still have to initiate planning,
and the acceptance/dispatch scheduler remains unfinished.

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
