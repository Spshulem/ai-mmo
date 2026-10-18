# Earned-item auction adapter

`Player:SubmitOwnedAuction(auctioneer, item, bidCopper, buyoutCopper)` is an opt-in native Lua method. `AiMmo.OwnedAuctionEnabled` defaults to false; enable it only for a controlled trial.

The shipped Compose overlay maps `AI_MMO_OWNED_AUCTION_ENABLED` to that native
configuration key and passes `AI_MMO_OWNED_AUCTION_TRIAL` to Lua. Both values
default to `0`. Set both to `1` only for the bounded trial below; the persistent
realm marker prevents a second attempt after a submission or indeterminate
result.

## Earned-loot trial (not a deployed market)

Loot evidence captures the actor's current session epoch. The timer re-resolves that reference; logout/relogin and expired observations invalidate it. Tests exercise the registered timer as well as direct submission helpers. The timer fix alone does not enable either trial gate or prove a sale.

Both model and claim callbacks resolve the player session again and look up the
exact auctioneer among the player's current nearby creatures. They never use
captured native player or creature objects after HTTP. Departure, despawn,
inventory/funds changes and expired sessions abort without submission; repeated
callbacks cannot open another claim. The same decision can explicitly include
one bounded selling trip as described below. This does not establish buyer
demand or a sale.

`04_owned_auction_trial.lua` is separately gated by `AI_MMO_OWNED_AUCTION_TRIAL=1`. It observes native loot event 32, accepts only a complete newly looted linen stack, excludes characters with material-using professions or active quest needs, and expires observations after one hour. Inventory imported or generated before that event is not eligible. Moving, splitting, merging or losing the recorded inventory stack invalidates it.

When no auctioneer is in interaction range, native world data can expose a
same-map, compatible-phase, non-hostile auctioneer spawn within 1,500 yards.
The offered `list_auction` choice explicitly includes a maximum five-minute
trip and the unchanged exact stack and quote. JEV or Luna may refuse; the
controller does not select the selling goal. After durable decision claim,
one native trip follows real terrain paths. Combat, changed control, competing
owned activity, no progress, invalid paths or expiry stop it. A persistent
per-decision marker prevents replay after restart. Spawn coordinates alone do
not prove arrival: an exact live interactable NPC must be observed. The adapter
holds its bounded scope until Lua rechecks the current session, NPC, inventory,
funds and quote, then invokes the existing native listing path once. Arrival
does not certify listing or sale. Native trip outcomes enter the soul event
inbox when the current soul mapping is available. This is not cross-map travel,
buyer demand, purchasing, or durable restoration of lost earned-stock evidence.

Before one native submission, an atomic persistent directory claim records the exact owner, item GUID, count, quote, pre-submit money and timestamps in `logs/ai-mmo-owned-auction-trial.once/intent.json`. Failed receipt writes prohibit submission. Rejection, uncertainty and restarts never automatically rearm the trial. Do not delete this marker. Treat any submitted result as unconfirmed until native inventory, auction, fee and mail evidence reconciles it. The fixed small trial quote is not an economic pricing model.

Still required: durable listing receipt reconciliation, demand-driven buyers, purchase and expiration mail verification, gathering/crafting goals, resource-aware prices and the acceptance tests in `specs/1-living-world/features/05-player-economy.md`. Administrative character grants are external funding, not earned economic revenue.

## Read-only native reconciliation

The complete-stack native handler now retains a bounded, read-only listing
witness: original item GUID and quantity, auction identity, body/native epoch,
boot, exact quote, deposit and before/after wallet. It records after the normal
transaction is submitted and explicitly does not certify database durability.
The ledger cannot submit an auction or replay a packet. The Lua reader refuses
human-controlled actors and stale boot/body evidence.

New loot observations retain their original native body identity in the durable
pre-dispatch journal. Reconciliation requires that original identity, the
independently admitted exact earned stock, fresh continuous-body evidence and
matching persisted auction/item/inventory/wallet before projecting
`auction.native_listing_verified` into the seller's own inbox atomically.
Legacy journals remain readable but cannot acquire retroactive body attribution.
The coverage reader counts this stage and its committed Luna reassessment
separately. It does not join unrelated purchases or collections into a sale;
the complete joined settlement and sustained production acceptance remain
separate gates. No trial marker is rearmed by this observation path.

`bun run scripts/reconcile-owned-auction.ts --intent <private-intent.json>` reads
the native trial intent and verifies the exact auction/item/owner/count/quote,
inventory removal and recorded deposit. Save its output privately. On later
checks, pass that initial output with `--receipt <private-listing-probe.json>`.
The probe uses a bounded read-only consistent database snapshot and never retries
an auction action. Retain the original listing receipt even after the listing is
gone; a prior receipt is trusted operator evidence, not a public API credential.

Native mail subjects identify the auction, item entry and count. A sale requires
matching native auction-won and successful-sale mail, counterparties, exact item
delivery, sale/deposit/fee arithmetic and available seller proceeds. Delayed mail,
already-collected proceeds, missing evidence, duplicate mail and mismatches stay
unconfirmed or conflicting. An expired return is not a sale. Mail evidence does
not prove buyer demand or seller wallet collection. No active listing means
unknown, not successful sale. This reconciler is not yet an autonomous seller,
buyer, durable action dispatcher or complete economic loop.

The method accepts an entire owned trade-goods stack in inventory, requires a living bot outside combat/instances with a nearby, spawned auctioneer, and rejects active quest requirements. Prices must satisfy `0 < bid <= buyout <= 10000` copper. The deposit must be at most 1000 copper and leave at least 100 copper on the character. The normal server auction handler charges the deposit and moves the existing item into a 12-hour listing.

`false` means adapter preflight failed. `true` means the native handler was invoked; it is not proof of a committed listing or sale. Never retry merely because a database receipt is delayed. Before a trial, record item GUID, owner, full stack count, and money privately. Verify the auction row, inventory removal, owner/count, and deposit delta before considering submission accepted. Later verify actual sale/mail settlement rather than inferring a sale from a missing listing.

The first runtime trial must select one disposable earned stack after checking profession/reagent needs, cap attempts persistently, and use current actor references on the world thread. Do not expose arbitrary script execution or item selection to generated dialogue. No stock or currency is generated. Listing, purchase, expiration, and recovery remain separate acceptance tests.

## Joined settlement evidence

The bounded gameplay reader joins one exact earned listing to one independently
chosen funded purchase, the original buyer-mail item pickup, and the separately
chosen seller proceeds collection. It requires the same auction, item GUID,
quantity, seller and buyer, native boot, exact sale/deposit/fee amounts, persisted
stage projections and correctly ordered native receipts. Missing, unrelated or
duplicate stages cannot be summed into a completed sale. All seller and buyer
reassessments must be committed Luna decisions explicitly citing their own
terminal evidence. The reader reports joined native outcomes separately from
exact-head production certification; it issues no gameplay or model commands.
