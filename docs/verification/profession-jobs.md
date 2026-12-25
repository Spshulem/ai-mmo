# Profession jobs: implementation and verification boundary

## Native crafting completion (integration in progress)

The standard Lua `CastSpell` method discards the core preparation result, and
the player spell-cast event runs before execution. Neither proves production.
The optional `Spell::ObserveAiMmoCompletion()` observer must be attached before
`prepare()`. It retains a read-only record of that exact spell's terminal
`finish(bool)` result without retaining a native spell pointer. A late observer
is rejected; missing completion stays pending; the first terminal result wins.
Normal casts without observers do not allocate a record.

The native observer unit test covers pending, success, failure, contradictory
duplicate completion and publisher destruction. The observer and crafting entry
point also pass a full pinned worldserver build with Playerbots and ALE. Neither
result certifies live crafting. The Lua producer must bind this observer to the
durable dispatch, use an ordinary non-triggered cast, and independently reconcile
exact reagent consumption, output and skill changes before settlement.
Do not set `cast_succeeded` from preparation, chat events or elapsed cast time.

`Player:StartCraftRecipe(spellId, trialId)` is the staged native entry point.
It requires an exact configured production trial and native evidence enabled,
a valid observed recipe and an alive, stationary, non-combat character outside
flight, groups, trade and another cast. It prepares a normal non-triggered spell
and returns a Lua completion reader reporting `pending`, `succeeded` or `failed`.
The reader owns only the completion record, not a player or spell pointer.
This primitive is not dispatch authority: the Lua producer must still validate
the single durable authorization and fresh actor identity before invoking it.
Native/Lua doubles cover eligibility gates and completion after spell destruction.
The pinned native build and staged deployment are verified; real Lua completion
reader lifetime during a craft and live crafting remain unverified.

`AI_MMO.craft_production.craft(player, spellId, demandId, demandVersion, reserves,
callback)` now connects recorded consent, proposal, acceptance, one durable
dispatch, a freshly validated native cast, bounded completion observation and
settlement. `reserves` maps reagent item IDs to protected counts. Authorization
must echo the complete intent, including nested recipe terms. The internal
acknowledgement decoder is bounded and rejects duplicate keys and unsupported
JSON values; it is not a general chat-text decoder.

Before casting, the producer resolves the actor again and requires the same
recipe, skill and inventory. After native success it requires exact reagent
consumption and output increase. It never retries native execution after an
ambiguous result, timeout or lost acknowledgement. Unsettled commitments retain
their durable reservations. Lua doubles pass the success flow and failure paths,
but do not prove native compilation, real consumption, earning or sale.

The optional one-shot caller additionally requires `LIVING_WORLD_PRODUCTION_SOUL_ID`,
`LIVING_WORLD_PRODUCTION_BUYER_SOUL_ID` (a distinct enrolled buyer),
`LIVING_WORLD_PRODUCTION_SPELL_ID`, `LIVING_WORLD_PRODUCTION_DESIRED_COUNT` (1–20),
`LIVING_WORLD_PRODUCTION_BUYER_SPELL_ID` (the buyer's learned consuming recipe),
`LIVING_WORLD_PRODUCTION_REAGENT_RESERVE` (protected count per reagent), and
`LIVING_WORLD_PRODUCTION_DEADLINE_UNIX` (absolute expiry within the next hour).
All default empty. This recipe-supply trial requires the configured desired
count to equal a reagent count in the buyer's learned recipe. It waits for
existing inventory, observes the buyer's actual usable stock and only attempts
production if that recipe shortage covers the output. The buyer's identity,
recipe and shortage are rechecked after the demand callback, before dispatch.
An arbitrary stock target is not evidence of demand. Consumable use, equipment
upgrades and other demand types need their own grounded callers.
An atomic private runtime marker is claimed before dispatch; restart or uncertain
execution cannot rearm the same trial. Missing participants, materials, consent
or demand never trigger item grants. This caller is a controlled verification
tool, not yet an autonomous recurring profession scheduler or proof of a sale.

## Supply distribution: remaining execution gap

`Player:ReadRendezvousReadiness(operationId, spawnId)` provides read-only
native capability evidence for a meeting offer: actor identity and position,
sample time, and the actual meeting spawn's coordinates and phase. It shares
the dispatch preflight, rejecting occupied/protected actors, a prior rendezvous,
missing travel strategy, forced travel, hostile or cross-map destinations and
destinations beyond 5,000 yards. It neither installs travel nor supplies soul
consent. Call it in the actor's owning game callback; do not retain player
pointers across asynchronous callbacks. The autonomous decision caller,
owning-callback integration and meeting-to-trade handoff remain required before
activation. Native syntax verification is not live travel or delivery proof.

`AI_MMO.rendezvous_offers.publish(actor, peer, operationId, commitmentId, terms,
decision, callback)` publishes one actor's explicit `meet` choice, after checking
native readiness against those exact terms and refreshing both session identities.
The actor's controller must invoke it from an owning game callback after making
its decision; it does not choose for either actor or automatically accept offers.
Only one request per actor may be outstanding, with a four-second acknowledgement
deadline and no automatic retries. The authenticated sidecar independently checks
the configured trial, sessions and freshness before recording. A recorded or
duplicate offer is not a commitment acceptance or movement authorization. Lua
contract tests use doubles; the autonomous caller and live bilateral flow remain
unverified.

Failed-meeting recovery uses the authenticated rendezvous `fail` endpoint with
an ordinary versioned commitment operation referencing a recorded native pair
result. Both legs must have ended, with fresh samples from the original dispatch
and current boot/body sessions. Waiting, a single terminal leg, stale evidence,
or a deadline alone cannot release either actor. Settlement atomically records
the failure and releases the meeting's actor reservations; it does not release
the crafted-item obligation, transfer inventory, or authorize a retry. Duplicate
failure operations acknowledge the original result without another transition.
Native terminal legs are immutable. Their transition timestamps may differ by
more than five seconds; a fresh native pair read can confirm both without
rewriting those timestamps. The whole paired observation must still be no more
than five seconds old, match current sessions and follow the durable dispatch.
Traveling/waiting legs additionally require a recent native evaluation. This
distinction prevents staggered stops from permanently stranding reservations.

The authenticated `dispatch` endpoint commits the accepted meeting as
indeterminate before returning its reconstructed dispatch scope and deadline.
Only the first request can receive `command_authorized:true`; duplicate requests
never reissue authorization, including after a lost response. The synchronous
`AI_MMO.rendezvous_send.send(first, second, expected, reply)` consumes that reply
in an owning game callback, rechecks both native bodies and claims one persistent
trial marker before sending either self-whisper. A partial send remains
indeterminate and cannot be replayed after Lua reload or restart. Submission
does not prove travel, arrival or delivery. No autonomous coordinator invokes
this path yet, and the private trial scope must remain disabled until callback
safety, partial-send reconciliation and the live handoff are verified.

For the pinned runtime, `World::Update` calls `MapMgr::Update` before
`ScriptMgr::OnWorldUpdate`. `MapMgr::Update` waits for its worker requests before
returning. ALE's `OnWorldUpdate` then runs the global timer processor and
`HttpManager::HandleHttpResponses`; the latter invokes Lua callbacks from its
response queue, not from HTTP workers. This source-level ordering permits
synchronous player access in those world callbacks. Reverify it when updating
the core or ALE pins; it is not a general guarantee for arbitrary hooks.

`AI_MMO.rendezvous_dispatch.start(first, second, expected, operation, callback)`
connects the authenticated dispatch response to the one-shot native sender on
that world callback path. It copies intent values, captures identity references
instead of retaining Player pointers, resolves both actors after the response,
and suppresses late callbacks after its four-second deadline. A transport
failure consumes this in-memory attempt; a later controller must not replay
the persisted operation. Autonomous decisions, partial-send recovery and live
delivery remain unfinished.

`AI_MMO.rendezvous_agreement.start(first, second, expected, decisions, callback)`
composes the native offer publishers, proposal, ordered bilateral acceptance,
and one-shot dispatch. `decisions` must contain each actor's explicit `meet`
choice; the coordinator does not generate either choice. It rejects duplicate
offers, unexpected versions, changed identities and a four-second pre-dispatch
timeout. After handoff the dispatch component owns its own deadline. The
composed Lua test uses the real offer/dispatch/sender components with mocked
HTTP and native methods; it proves sequencing and failure behavior, not native
travel. No automatic trial caller or successful trade handoff is enabled.

After submitted or indeterminate native sends, the agreement coordinator starts
`AI_MMO.rendezvous_watch`. It resolves current actor references for each paired
sample, reports a newly observed meeting once, and monitors for at most 310
seconds. Only a newly recorded `both_legs_ended` result can trigger one failure
settlement request. Duplicate observations, missing actors, transport failures
and the monitoring deadline cannot release reservations. The publisher exposes
the recorded event ID and fresh projection to the watcher without replaying a
duplicate projection. Watcher outcomes are subsequent callback events after
the initial dispatch outcome; `meeting_observed` is not delivery. A successful
meeting-to-trade handoff and reconciliation of never-started legs remain open.

The authenticated `/living-world/native/rendezvous/handoff` endpoint requires
both configured rendezvous and material-trade trials. Given a fresh recorded
meeting, an existing proposed trade and both native trade acceptances, it
atomically fulfills the meeting and transfers both actor reservations into the
accepted trade. There is no unreserved interval. The item, quantity, craft
operation, demand and participants must match the meeting obligation. Duplicate
handoffs never authorize game commands. The ordinary trade issuer must still
validate the accepted journal, current demand and craft-delivery binding before
authorizing one native transfer. The Lua trade caller accepts an optional final
handoff argument with `meeting_operation_id` and `meeting_event_id`. It records
both trade offers and proposes the trade, then uses this atomic endpoint instead
of ordinary acceptance. Only a nonduplicate acknowledgment advances to normal
trade dispatch. The matching meeting watcher stops after handoff confirmation;
this is not delivery confirmation. Existing trades without the argument retain
their ordinary acceptance path. Both paths have Lua contract coverage, but the
automatic delivery caller and a successful live handoff/sale remain unverified.

Profession callers use registered ALE methods for idle-body prechecks. Flight
uses `HasUnitState(0x00000100)`, matching the pinned native `IsInFlight` guard;
`IsTaxi` identifies a flight-master NPC and is not a substitute. Craft trials
wait for an alive, idle, noncombat, ungrouped crafter before observing demand and
recheck before claiming their one-shot marker. Native guards remain authoritative
if activity changes during the subsequent handshake. Validate bindings against
the installed core with `python3 scripts/test-profession-lua-bindings.py PATH_TO_CORE`.
Lua doubles alone do not prove that an API exists in the runtime.

A crafter without materials does not imply a realm without materials. Inspect
both its available inventory and potential suppliers before choosing gathering,
training or purchasing. Persisted inventory is candidate-selection evidence only:
it can include banked, reserved or pre-existing stock and does not prove earning.
Likewise, possession of a skill does not establish knowledge of a usable recipe.

The pinned `SellVendorItemsVisitor` accepts both `ITEM_USAGE_VENDOR` and
`ITEM_USAGE_AH`. Consequently, auction classification alone does not preserve
goods for a community market. Do not disable vending globally: unbounded retained
stock can exhaust bags and prevent normal progression.

The remaining supply path must connect a fresh recipe deficit to a witnessed
supplier offer, bilateral consent, bounded native inventory reservations, ordinary
transfer or auction fulfillment, and both participants' memory. Protect quest and
personal profession reserves; reconcile custody and payment, release reservations
only on authoritative outcomes, and preserve uncertainty across restart. A gift
can supply crafting but is not a sale. Operator-wide inventory audits must not
silently give souls knowledge of unseen private inventories. Verify this path
with existing stock before claiming that more gathering or population is needed.

The `material_trade` commitment contract binds exactly the named supplier
and recipient, one complete stack, demand revision, price and protected reserves.
`validateMaterialTrade` reconciles both inventories and wallets against the same
operation, boot and actor generations. Zero-price transfers are gifts, never
sales. Its tests reject partial payment, unmatched custody, identity substitution,
stale observations and reserve violations.

`MaterialTradeStore` journals uncertainty before returning a one-shot dispatch
authorization. Both accepted participants must remain reserved and match the
current native boot, body and generation. A duplicate dispatch never authorizes a
second command, including after a store restart or expiry. Settlement requires
an injected authority to verify native completion and persisted custody/payment;
there is no permissive default. Only a reconciled settlement releases both actors.
The isolated `sidecar/scripts/test-material-trade-db.ts` fixture passed bilateral
reservation, 20-way dispatch/settlement races, restart, denied authority and
incorrect-payment checks. Those observations are synthetic, not game outcomes.

`MaterialTradeEvidenceStore` and `materialTradeCommitmentAuthority` now verify
separate recorded supplier and recipient decisions. Each decision describes only
that actor's own holdings, binds the peer's body/generation and identical terms,
and expires for authorization after five seconds. Dispatch requires both accepted
decision records and the recipient's current native demand revision. Missing or
altered evidence, underfunded decisions, stale consent and missing demand were
rejected in the isolated database fixture. Recording native completion still
cannot settle without the mandatory independent persisted-transaction verifier.

Native decision generation/transport, inventory protection, the ordinary
trade-window executor and the independent persisted-settlement verifier remain unfinished.
There is no enabled material-trade route or autonomous executor in this stage.

The opt-in native trade observer (`azerothcore-trade-completion.patch`) attaches
before either actor accepts and retains no player/trade pointers after cleanup.
Observed trades use the core's asynchronous inventory/gold transaction callback:
only its successful commit sets `Committed`. Client `TRADE_COMPLETE` is not that
proof. Failed commits set `Failed`; abandoned callbacks stay `Pending`, including
session loss. Unobserved trades retain the existing save path. The installer now
includes this patch. An isolated check against the pinned core passed patch
application/reversal and compiled the actual patched observer API for lifetime,
late-attachment and terminal-state tests. Full core compilation, executor wiring
and live persistence fault tests are still required; this patch is not deployed.

`AiMmoMaterialTrade.h` provides the world-thread native transfer helper. Its exact
trial and supplier/recipient GUID environment gates default to disabled; both
actors must be bots. After durable sidecar authorization, it rechecks proximity,
full inventory stack, funds and reserves, opens an ordinary trade, sets only the
agreed item/payment and invokes normal acceptance handlers. An in-boot trial
guard prevents a second attempt. A retained commit observer plus before/after
snapshots is returned without calling the transfer successful. Isolated native
doubles verify guards, handler order, payment/stock deltas, rejected offers and
duplicate prevention; they do not prove real core integration or gameplay.

The installer now registers the guarded `Player:StartMaterialTrade(recipient,
item, count, price, supplierReserve, recipientGoldReserve, trialId)` Lua primitive.
It allocates its retained reader before execution and stores only snapshots and
the shared transaction observer, never player/item pointers. The reader returns
`attempted`, `persistence` (`unconfirmed`, `pending`, `committed`, or `failed`) and
both inventory/wallet before/after pairs. Native-double tests cover pending to
committed reads and handle destruction; isolated patch checks preserve crafting
installation compatibility. Actual Lua garbage collection, the full native build
with this bridge, authenticated sidecar transport and live settlement remain
unverified. No trial is enabled by default and this bridge is not deployed.

Material-trade receipts must explicitly carry `persistence: "committed"` from
that retained native transaction observer. Correct inventory/payment deltas and
`native_trade_completed: true` cannot replace it: pending, failed, unconfirmed
and legacy receipts missing persistence are rejected before settlement authority
runs. This check supplements independently recorded evidence; a caller-supplied
string alone is not trusted proof of a save.

`materialTradePersistence(charactersSchema)` supplies a read-only saved-state
check after the independently recorded native receipt. It compares both saved
wallets and carried-item totals using the pinned `GetItemCount(item, false)`
slot rules, including equipped inventory bags and keyring/currency slots but
excluding bank, bank bags, mail and auctions. Missing characters, wrong item
ownership, duplicate custody rows or changed totals preserve uncertainty. The
schema identifier is validated before constructing qualified queries. This is
corroboration of the exact native commit callback, not proof of earning or a
historical reconstruction when a bot has already spent/moved the received stock.

The authenticated `/living-world/native/material-trade/` endpoints now connect
`evidence`, `propose`, `accept`, `dispatch` and `settle` to those stores and the
saved-state verifier. They require `LIVING_WORLD_MATERIAL_TRADE_TRIAL_ID`, an
explicit enrolled cohort with at least two souls, native evidence, and
`LIVING_WORLD_MATERIAL_TRADE_CHARACTERS_SCHEMA` (the operator's character database
name). The database principal needs read access to that schema's `characters`,
`character_inventory` and `item_instance` tables; no game-table write permission
is needed by this verifier. Exact supplier/recipient character GUIDs additionally
gate the native helper. All four material-trade settings are blank by default
and pass through both Compose layers. Requests are limited to 16 KiB and redact
database errors. The coordinator below connects those endpoints, but a live trial
remains unverified; configuring these endpoints alone does not create commerce.

`28_material_trade.lua` now connects a caller-provided witnessed offer and demand
to separate native supplier/recipient decisions, both acceptance records, exact
dispatch authorization, the ordinary trade primitive, committed observation,
native result evidence and saved-state settlement. It copies terms before async
work, re-resolves both actor generations and checks nearby alive/noncombat actors,
the original full stack and protected reserves before execution. Each request has
a timeout and duplicate-callback guard; no uncertain native action is retried.
Lua fixtures cover the complete protocol, altered authorization, expiry, changed
generation and pending/failed saves. Autonomous offer discovery, real client/core
execution and earned provenance are still unfinished.

`29_material_trade_trial.lua` supplies a disabled-by-default one-shot launcher.
In addition to the trial/body settings, configure `SPELL_ID`, `ITEM_ID`,
`PRICE_COPPER`, `SUPPLIER_RESERVE`, `RECIPIENT_GOLD_RESERVE`, and `DEADLINE_UNIX`
with the `LIVING_WORLD_MATERIAL_TRADE_` prefix. The deadline must be within one
hour. It waits for nearby enrolled bots, verifies the recipient's learned recipe
has an actual material deficit, selects an existing full supplier stack and
publishes only that deficit as demand. It does not teleport or grant anything.
A private atomic `.once` marker is claimed before dispatch; do not remove it to
retry an ambiguous transfer. Lua tests verify no-deficit/distance rejection,
duplicate callbacks, marker failure and expiry. The launcher is not live-verified
and an operator-selected trial is not autonomous market discovery or earning.

## Operator visibility for production and trade

The Inspector commitment table distinguishes unresolved dispatch, recorded
production and settled transfer. It projects only matching, integrity-checked
dispatch/settlement journals at the current commitment revision. Historical
receipts are checked against their observation time; old records are not current
inventory observations. Raw actor/session identities and journal payloads are
not returned. Fixtures exercise malformed hashes, mismatched revisions, pending
database saves and rendering of all three stages.

This view does not certify earned inputs, buyer use or craft delivery. Produced
demand obligations remain reserved until a separate delivery reconciler exists.
Browser layout and a live economic outcome still require verification.

Private whisper context also includes up to three validated historical craft or
trade outcomes for the speaking soul. Recall requires its accepted participation,
matching proposal/dispatch/settlement hashes and a corroborating native result.
Supplier and recipient roles remain distinct; receipt times are historical, not
fresh inventory. The projection omits raw journals, actor/session identifiers and
instructions to repeat actions. It shares the Inspector's economic validation
and additionally checks native corroboration and participant ownership. Public
chat does not receive this private history. Fixtures cover later-session recall,
cross-soul rejection, uncertainty, duplicates and unavailable storage; actual
cross-session conversational recall still needs live verification.

## Paid training transport (not live-certified)

`LIVING_WORLD_TRAINING_TRIAL_ID` is empty by default. Setting an exact commitment
UUID enables the authenticated `/living-world/native/training/` endpoints:
`evidence`, `propose`, `accept`, `dispatch`, and `settle`. Native evidence and an
explicit cohort are also required. All requests are limited to 16 KiB and the
configured commitment; database errors are redacted.

A current native quote records a policy decision to train, the learner's saved
profession preference, and exact trainer/recipe/price/reserve terms. Proposal and
acceptance verify those terms against the independently recorded quote. Consent
must occur within five seconds of the observation. Dispatch rechecks preference
and identity and journals uncertainty before returning one authorization. Exact
dispatch retries never authorize a second native action. Settlement requires the
separately recorded native result with exact learning and payment evidence.

Verified in an isolated database: real proposal/acceptance transitions, missing
preferences, changed preferences before spending, wrong trials/terms, stale
consent, 20-way observation/dispatch/settlement retries, held uncertainty and
restart no-replay. Focused transport tests cover authentication, disabled gates,
body limits, schema validation, trial mismatch and error redaction.

`AI_MMO.craft_training.train(player, trainer, spellId, maxCost, reserveGold, callback)`
connects the native quote to these endpoints. It requires a live enrolled bot and
a valid native quote, resolves the trainer again after asynchronous consent, and
rechecks the price before calling `TrainCraftRecipe`. Only a fresh, matching
single-dispatch authorization permits that call. Duplicate callbacks, timeouts,
changed actors, changed prices and lost result responses never retry payment.
One invocation consumes the local trial attempt; durable commitment state still
prevents replay after restart. Uncertain outcomes retain their reservations.
The Lua fixture passes these failure paths and the successful payment/settlement
path using native doubles, not live characters.

An optional bounded caller sets `LIVING_WORLD_TRAINING_SOUL_ID`,
`LIVING_WORLD_TRAINING_SPELL_ID`, `LIVING_WORLD_TRAINING_MAX_COST`,
`LIVING_WORLD_TRAINING_RESERVE_GOLD` (both in copper), and
`LIVING_WORLD_TRAINING_DEADLINE_UNIX` alongside the exact trial UUID. The absolute
deadline must be in the next hour; restarting does not extend it. Every five
seconds it checks one enrolled learner and at most 32 nearby creatures. Only an
eligible native quote starts the dispatcher. The caller stops after one attempt,
expiry or native API failure. Empty configuration keeps it disabled.
Autonomous trainer travel and one live paid learn remain unfinished: the caller
uses existing movement and cannot make a distant trainer accessible.
Do not treat a fulfilled fixture as a live profession result.

## Planning and recorded demand

The pinned Playerbots `BuyAction` temporarily supplies money and restores the
previous balance when its gold cheat is active. Such purchases cannot certify
an earned economy. The native `QuoteCraftReagent` / `BuyCraftReagent` bridge
instead calls the core vendor path without changing the buyer's money first.
It permits one vendor pack only when needed for a known single-output recipe,
counts banked stock, rejects overbuying and alternate-currency prices, and
requires an interactable vendor, available stock, price cap and protected gold.
It reports actual before/after money and inventory. The core's boolean return
describes limited vendor stock, not purchase success; receipts must use deltas.

The native-double fixture covers quote non-mutation, payment/item changes,
banked stock, caps/reserves, changed recipe and interaction, alternate currency,
and a rejected core purchase. This primitive is not yet connected to durable
purchase consent/dispatch/settlement or a live job. It must never be replayed
after an ambiguous native attempt. No purchase or earning is certified yet.

The purchase bridge also passes a full pinned native image build, separate from
activation. `validateReagentPurchase` binds operation, commitment, session, actor,
vendor/slot, recipe and item; it requires the exact quoted money delta and one
pack's observed inventory increase within the dispatch window, preserving gold
and rejecting overbuying. Its focused tests cover identity substitution, unchanged
or mismatched stock/payment and stale receipts. Validation returns neither
command authority nor economic certification: an independent native recorder and
durable dispatch/settlement store are still required before enabling purchases.

`ReagentPurchaseStore` now journals dispatch uncertainty before returning a
single authorization, checks the accepted buyer's held reservation and current
native identity, and settles only matching inventory/payment receipts. Mandatory
offer/result authority callbacks have no permissive defaults. Exact retries
cannot spend twice or release uncertain reservations. An isolated MySQL fixture
passes 20 concurrent dispatches and 20 settlement retries, changed terms/session,
missing authority, contradictory deltas, and restart no-replay.

`PurchaseEvidenceStore` now records immutable native quotes/results, and purchase
consent verifies a fresh quote, actual recipe reagent need, saved profession
preference and the exact current output-demand revision. Dispatch rechecks demand
and preference. The isolated fixture uses real proposal/acceptance transitions and
checks duplicate observations, stale consent, invalid recipes/quantities, changed
demand/preferences, and receipt provenance. These tests do not certify a live purchase,
craft or sale; recorded demand is not a reserved sale or guaranteed buyer.

`LIVING_WORLD_PURCHASE_TRIAL_ID` now gates authenticated native purchase endpoints
under `/living-world/native/purchase/`: `evidence`, `propose`, `accept`, `dispatch`,
and `settle`. Empty configuration disables all five. Requests are limited to
16 KiB, strict contracts and the exact configured commitment before database
access; internal database errors are redacted. The endpoint tests cover required
authentication, disabled configuration, oversized/invalid requests, wrong trial
and error redaction. No endpoint performs the native buy itself or permits replay.

`AI_MMO.reagent_purchase.buy(player, vendor, spellId, itemId, demandId,
demandVersion, maxCost, reserveGold, callback)` now connects the native game to
these endpoints. It observes the actual learned recipe and vendor offer, then
proposes, accepts and requests one durable dispatch. Before purchase it resolves
the vendor again and rechecks recipe output, stock, pack size, slot and price.
It records actual native money/item results separately before settlement.
Duplicate callbacks, lost responses and native exceptions never replay the buy.
Lua tests cover that flow and changed sessions, price, stock and authorization.
An optional bounded caller sets `LIVING_WORLD_PURCHASE_SOUL_ID`,
`LIVING_WORLD_PURCHASE_SPELL_ID`, `LIVING_WORLD_PURCHASE_ITEM_ID`,
`LIVING_WORLD_PURCHASE_MAX_COST`, `LIVING_WORLD_PURCHASE_RESERVE_GOLD` and
`LIVING_WORLD_PURCHASE_DEADLINE_UNIX` along with the trial UUID. Costs are copper;
the absolute deadline must be within the next hour and is never extended by a
restart. Empty values disable it. Every five seconds the caller checks one
enrolled buyer, reads the actual recipe output and asks authenticated
`/living-world/native/purchase-demand` for a fresh matching need. An empty result
does not invent demand. The dispatcher rechecks the returned demand revision.
At most 32 nearby creatures are considered, and the trial stops after one
attempt, expiry, changed session or API failure. Native pointers are resolved
again after the demand lookup. No travel, teleportation or inventory grant occurs.
Caller tests cover duplicate callbacks, empty demand, session changes, absolute
expiry/restart and API failures. Vendor travel, live payment and downstream
gathering/crafting/sale verification remain open.

The profession planner selects a supported, funded craft from known skills,
known recipes and active demand, retaining inventory reserves. Its output is
intent, not command authority or a production receipt. Inputs must come from an
authenticated native observation path; a structurally valid snapshot alone is
not proof that a recipe or item exists in the realm.

Migration `029_profession_preferences.sql` stores per-soul preferences and
immutable update receipts. The authenticated living-world preference routes are
cohort-bound. Writes check current native identity, learned saved profession
skills, observation age and expected version. Exact retries preserve the result;
competing revisions cannot overwrite a winner. An explicit empty list is valid.

`LIVING_WORLD_PROFESSION_PREFERENCES_ENABLED=1` opts the Lua initializer in for
the existing native evidence cohort. It reads actual learned skills from each
live bot and persists a stable, varied starting preference only when no preference
exists. Keep native evidence enabled and install the migration before opting in.
No skills, items or money are granted. Human takeovers and changed native sessions
are rejected. At most one initialization is in flight and three attempts per
soul per runtime are made; saved choices, including empty choices, are preserved
on restart. Later deliberate preference changes use a new versioned update.

Verified: planner unit cases; preference/route tests; isolated MySQL runs with
20 identical requests, 20 competing revisions, stale/unknown-skill rejection,
immutable receipts and a new-runtime read; Lua initializer tests. SQL fixtures
are separate databases and never modify live characters. None of these tests
certifies completed gathering, crafting, a sale, an enchant or a recipient upgrade.

The store-backed planning entry point loads the persisted preference version.
Uninitialized or explicitly empty preferences produce no job; ordinary preference
ordering guides supported, funded crafts. Plans retain the preference version for
later revalidation, but do not reserve inventory or authorize execution.

`ReadCraftRecipe` reads the live character's known recipe, skill requirement,
single deterministic create-item output and native reagents. The Lua observation
adapter scans only backpack/bag inventory, excludes bound and quest-needed stock,
and requires explicit reserves for each reagent. It accepts at most 16 reviewed
recipe IDs; unsupported recipes return no metadata. This is not a complete
profession catalog and does not certify a cast or actual output quantity.

The on-demand Lua planning path posts these observations to authenticated
`/living-world/native/profession-plan`. The planner checks current boot, body,
generation and preference revision in one transaction. Results are planning only:
no inventory reservation, casting authority, demand certification or receipt.
One request may be in flight; stale-session responses are discarded. No autonomous
timer invokes this path yet. A real demand producer and work dispatcher remain
required; passing fabricated demand to a planner is not economic activity.

`planReplenishment` can derive short-lived self-replenishment demand from explicit
stock targets, native item usability and actual inventory including banked stock.
It skips fulfilled targets and rejects duplicates and targets above 20 units.
This on-demand path connects to the funded planner; it does not publish shared
demand, reserve purchases, infer affordability or run autonomous jobs. Policy
stock targets are desired quantities, never evidence of consumption or earnings.

Migration `030_item_demand.sql` and authenticated POST
`/living-world/native/item-demand` add durable, versioned shortage observations.
Install the migration before calling the endpoint. Each observation is checked
against the current native boot, body and generation. Exact event retries return
the original receipt without refreshing expiry; changed retries and competing
revisions fail closed. Shortages expire after 30 seconds. Each soul is limited to
16 tracked item types; this is a lifetime catalog limit until a safe retirement
protocol exists. No automatic deletion or replacement is performed. Receipts are
retained for deduplication; operators must budget storage before enabling a
continuous producer. Stored demand is not a reservation or a purchase order.

The Lua `planCurrent` entry point calls `/living-world/native/profession-plan-current`,
which reads shared demand directly from storage in the planner transaction. It
rejects caller-supplied demand and excludes offline, remapped, retired-generation,
expired and fulfilled records. The selected buyer and demand revision are returned
for later execution-time revalidation. The older `plan` entry point remains a
caller-input preview only. Neither path reserves inventory or authorizes a craft.
`AI_MMO.item_demand.publish(player,itemId,desiredCount,callback)` now reads the
saved revision and publishes native usability and stock including banked items.
Fulfilled or unusable targets are published too, clearing an old shortage. It
requires an enrolled, acknowledged native session. Transport retries preserve
the exact event and observation, stop after three attempts, and do not rebase
conflicting revisions. Responses from changed sessions are discarded. Its GET
revision route is authenticated, cohort-bound and non-cacheable. A revision
lookup alone never proves fresh demand.

Publication is on-demand by default. An optional observation-only trial sets
`LIVING_WORLD_DEMAND_REFRESH_ENABLED=1`, `LIVING_WORLD_DEMAND_SOUL_IDS` (one to
four comma-separated enrolled soul IDs), `LIVING_WORLD_DEMAND_ITEM_ID` and
`LIVING_WORLD_DEMAND_TARGET_COUNT` (1–20). `LIVING_WORLD_DEMAND_OBSERVATION_SECONDS`
defaults to 900 and permits 30–3600 seconds. It samples one selected soul every
five seconds, with a shared in-flight limit and confirmed native-session checks.
Invalid configuration disables the trial; it never expands the native cohort.
Apply configuration with a deliberate worldserver restart, not Lua hot reload.
A restart begins a new observation window; do not leave the trial enabled as a
permanent restart policy. No crafting, purchasing or inventory mutation occurs.
Desired quantities do not prove consumption or earnings.
Lua tests cover banked counts, fulfilled/unusable targets, unchanged retry
identity, conflict rejection, stale sessions and bounded attempts.
Focused endpoint/store tests passed, including authentication, payload bounds,
staleness, corrupt receipts and collision rollback. The isolated MySQL fixture
also passed 20 identical requests, 20 competing revisions, stable demand identity,
fulfilled shortage and restart rejection. None of these checks proves a live sale.

The isolated database test also verifies one soul planning for another's stored
shortage and rejection of caller-supplied demand, offline buyers, expired needs
and fulfilled needs. These are fixture outcomes, not live economic activity.

Remaining: autonomous target policy and demand refresh, autonomous job selection;
commitment-backed crafting and gathering dispatch;
native input/output and payment receipts; profession gains and recipient use;
Inspector job/outcome views. The authenticated Inspector now exposes saved
profession choices (including explicit refusal), their revision and timestamp.
Missing records and read failures are distinct; neither is treated as inactivity.
This read-only panel is available for offline souls too and does not certify
current work, earned skill gains, crafted goods or sales. Retain the community scope's economic-loop and
fault-injection acceptance gates. Do not count preferences or emitted plans as
completed jobs.

`craft-production.ts` defines the single-cast intent/receipt boundary for the
missing production executor. It validates native actor/boot/generation and
dispatch identity, a short deadline, exact reagent consumption after reserves,
exact output increase and bounded observed skill change. Unsupported random
outputs, input/output overlap and ambiguous inputs fail closed. Synthetic tests
exercise identity changes, missing consumption, reserve violations, excess output
and stale receipts. This contract is not wired to native casting or settlement
yet: an authenticated native producer, durable dispatch, demand and inventory
reservation, and journal settlement are still required. Even a validated receipt
does not establish earned input provenance, recipient usefulness or a sale.

`CraftProductionStore` now binds that intent to an accepted single-crafter
commitment and its exact recipe, reserves and demand revision. It journals an
indeterminate state before authorizing one cast; duplicate dispatches never
authorize another. Settlement requires fresh native actor identity, the original
dispatch and a mandatory trusted receipt authority before releasing the actor.
The authority must authenticate independent native consent/receipts; there is no
default authority or enabled production endpoint.
An isolated database fixture verified denied authority, changed terms/generation,
20 concurrent dispatch/settlement retries, retained uncertainty, and no replay
after restart. Its authority callbacks are synthetic: native casting, demand
reservation and receipt authentication were not covered by that initial fixture.

Migration 031 adds durable crafting demand obligations. Dispatch now locks a
fresh, same-boot demand revision and reserves only its uncovered quantity within
the commitment transaction. Competing crafters read current locked reservations,
not an earlier repeatable-read snapshot. Settlement marks the obligation produced
but does not reduce observed buyer demand or release production capacity: neither
crafting nor expiry proves delivery. The isolated fixture additionally verifies
two independent crafters competing for one shortage and rejection of another
craft after output is produced but undelivered. There is intentionally no
automatic reservation-release path. Native receipt authentication, actual casting
and verified delivery reconciliation still need implementation before enablement.

The crafting evidence store and commitment authority now require independently
recorded, hash-checked native offers/results tied to current body mappings and
boot/generation. Proposal and dispatch recheck explicit crafting consent, retained
profession preference, supported observed rank and funded inputs after reserves.
Settlement matches the recorded result to the exact dispatch receipt. The isolated
database fixture now exercises these authorities, including missing consent,
missing preference, changed event content and settlement without a saved result,
alongside concurrency and restart checks. Fixture observations remain synthetic;
HTTP transport authentication and the native recipe/casting producer are not wired
yet, and this does not certify native crafting or earned provenance.

The internal `/living-world/native/production/{evidence,propose,accept,dispatch,settle}`
transport is now wired behind the existing sidecar authentication and request-size
limit. It defaults off. `LIVING_WORLD_PRODUCTION_TRIAL_ID` must name one exact
commitment UUID and requires native evidence and an explicit cohort. Wrong-trial,
malformed, unauthenticated and disabled requests cannot dispatch work. Database
errors return generic responses without connection details. Migration 031 is
required before using the trial. Keep the setting empty until the native producer
is implemented and verified; no route itself casts a spell. Focused HTTP tests
verify these boundaries, not a live production loop.

Unavailable plans now include bounded prerequisite evidence: recipe not observed
in the supplied catalog, insufficient observed skill, native output exceeding
demand, or the exact material deficit for one craft after protected reserves.
These are not instructions to grant skills/materials or permission to train,
purchase or gather. Missing recipe evidence is not proof that no recipe exists.
The current pinned Playerbots trainer action may skip cost with its gold cheat;
the craft-request action requires a master. An earned autonomous implementation
must explicitly address both rather than treating those actions as certified
bot-only training and production.

The native `TrainCraftRecipe(trainer, spellId, maxCost, reserveGold)` primitive
uses the core trainer payment path rather than the Playerbots shortcut. It
requires an alive, out-of-combat player, an interactable tradeskill trainer,
an existing supported profession and a directly taught single-output crafting
recipe. It rejects learned spells, capped prices and protected-gold violations.
Wrapped trainer spells and starting new professions are deliberately unsupported.
A returned table reports an attempted call, learned state and before/after money;
it is not a durable receipt. Never replay an attempted call after an ambiguous
acknowledgement. The gated dispatcher above now invokes this primitive; native
trainer travel and live settlement verification remain required.

Training proposal terms now require exactly one learner, a supported profession,
the recipe spell, maximum cost and protected gold. Other cooperative commitment
kinds still require at least two participants. The existing quest authority does
not authorize these training terms. The training receipt validator binds operation,
commitment version, native boot/body/generation, trainer and spell; it requires
new learning and an exact quoted money delta inside a fresh dispatch window.
Mismatched, expired or contradictory receipts remain unacknowledged. This helper
does not authenticate a producer, persist a dispatch/receipt, reserve funds or
certify completion by itself. Those integration gates remain open.

`CraftTrainingStore` now persists dispatch uncertainty and its immutable journal
before returning one spending authorization. Exact retries never authorize a
second command. Settlement verifies the original intent, accepted/reserved learner,
commitment terms, current native session and a matching learning/payment receipt;
it atomically fulfills the training commitment and releases its reservation.
Rejected or uncertain proof leaves the reservation held. Native offer and receipt
authority adapters are mandatory constructor inputs, with no permissive default.
An isolated MySQL test covers 20 dispatch retries, 20 settlement retries, withheld
authority, retained uncertainty and restart no-replay. The gated transport and Lua
dispatcher now invoke this store; these fixture results do not prove live training.

`TrainingEvidenceStore` records immutable, current-session native quotes/results;
`nativeTrainingAuthority` checks their integrity and binds a commitment's source
quote to the dispatch price, profession, recipe, trainer, actor and spending limits.
Settlement must match the separately recorded native result, not just submitted
success fields. The connected isolated-database test covers missing evidence,
20 observation/dispatch/settlement retries and restart no-replay. The recorder
must only be called by the authenticated native transport. The gated Lua producer
records quotes/results through that transport. Live travel, dispatch and
settlement acceptance remain open.

`QuoteCraftRecipe(trainer, spellId, maxCost, reserveGold)` uses the same native
eligibility, interaction, price and reserve checks as training without calling
the teaching API. It reports actual quoted cost, profession and spell, and
unchanged money/learning state. The training result now reports that same
metadata for reconciliation. A quote is not an authorization or a guaranteed
future price; dispatch must obtain fresh evidence and training rechecks locally.

`scripts/test-craft-training-install.py PATH_TO_FINAL_MOD_ALE_SOURCE` verifies
the actual staged installer against copied native files. Fresh, recipe-only,
training-only and final installations must converge byte-for-byte, and a repeat
installation must leave both files unchanged. This test passed on the pinned
native source; it neither builds nor mutates the source directory supplied.

The Inspector's **Inspect recorded item needs** panel uses authenticated
`/inspector/api/item-demand/:soulId` to show a bounded per-soul demand catalog.
It distinguishes active-at-sample, expired, unavailable-session and no-shortage
observations, with revision and observation/expiry timestamps. Empty records and
read failures are separate states; neither proves there is no economic demand.
Body identifiers, session identifiers and raw source payloads are not returned.
This panel does not certify consumption, affordability, reservations, crafting
or sales. Refresh to recheck; the displayed sample is not a live subscription.

Directed soul whispers can now include the soul's own fresh native needs as
short-lived awareness. Expired, fulfilled, invalid or unavailable-session records
are omitted. The context includes observation/expiry times and does not assert
current work, payment, consumption, a trade agreement or production. Other souls'
private state is not included, and this context is not added to public channels.
This is not full three-tier memory or an action guarantee: prior conversation
history remains historical, and client-level response/follow-through verification
is still required.

## Reagent travel adapter (not live-certified)

The self-issued `go reagent <known-spell-id> <reagent-item-id>` Playerbots command
selects an item-specific vendor through the pinned native travel manager. It
rejects unknown/non-crafting spells, already-owned inputs (including bank stock),
combat, groups, battleground queues, teleporting, an owned quest objective and
existing forced travel. The selected destination must be on the current map;
the forced travel intention expires after five minutes. It does not buy items,
grant resources or report that a profession job has completed.

This command does not require a human master, but its event owner must be the
bot itself. Ordinary `go` commands retain their existing master requirement.
`python3 scripts/test-reagent-travel.py` compiles the actual adapter and dispatch
code with native doubles and sanitizers. It covers protected activities, unknown
recipes, banked inputs, malformed/foreign commands, failed vendor selection,
cross-map rejection and the bounded forced target; it does not prove pathfinding.

The purchase trial can opt in with `LIVING_WORLD_PURCHASE_TRAVEL_ENABLED=1`.
After fresh whole-craft demand and an unreserved, current buyer observation, it
can issue one native trip when no nearby vendor quote succeeds. A private durable
marker prevents retry after restart or an uncertain dispatch; the trial needs
at least five minutes remaining before issuing travel. This explicitly configured
operator trial is not autonomous job acceptance: the availability hint does not
reserve the soul. Native protected activities are checked again at execution.
Travel is off by default. Arrival continues through separate purchase consent
and payment verification; a travel command is never a receipt or completion.

For an operator trial without nearby humans, `AI_MMO_REAGENT_ACTIVITY_GUID` must
identify the selected buyer's native character. The pinned module otherwise
denies detailed pathfinding to bots active only through background rotation.
Only a successfully selected reagent trip creates the five-minute activity
allowance. It is invalidated by a changed vendor, acquired input, protected work,
lost eligibility or expiry; it is not restored after restart. Server ticks over
200 ms retain native activity fallback. This neither purchases items nor makes
the entire population fully active. The native tests cover the allowance's
lifecycle; live arrival, scheduling and purchase remain unverified.
Live pathfinding, interference from native RPG behavior, timeout recovery and
arrival-to-purchase continuity remain acceptance requirements.

### Arrival-radius regression and latest trial evidence

The pinned `TravelTarget::copyTarget` invokes `setTarget`, which resets the
per-target radius. The reagent adapter must set interaction radius on the owned
target **after** `setNewTarget`; setting it on the temporary target is lost.
The native double now models that reset and asserts the final owned radius.
This regression test proves adapter ordering, not live arrival or purchase.

A capped live trial of revision `04634f5` reached native reagent selection, which
reported `rejected`. The sampled buyer had no active travel destination, and the
trial had no commitment or buyer reservation; no relevant item gain was observed.
The exact rejection predicate is not yet diagnosed. Preserve the consumed travel
marker rather than replaying the request. The radius fix does not establish the
cause of this earlier rejection. Vendor arrival, paid purchase, crafting and an
earned sale remain unverified.

Native reagent selection now captures a bounded rejection reason on the owning
AI thread. The cached objective endpoint and Inspector expose recipe, protected
target, vendor lookup, inactive/missing position and cross-map failures without
reading mutable native objects from the remote worker. Older snapshots remain
readable with an unknown reason; malformed or contradictory reason/result pairs
are rejected. A reason records the last attempt, not current eligibility or
permission to retry. Native adapter and parser tests cover these classifications.

The next diagnostic trial returned `vendor_not_found`. Inspection of the pinned
source found that `SetNpcFlagTarget` reads `rpgNpcs`, populated only by
`LoadQuestTravelTable`, which has no callers in that source. Current navigation
uses a separate initialization path. The reagent-only replacement searches native
spawn data within 5,000 yards on the same map, filtering vendor flags, catalogued
stock and non-hostile faction reaction. It does not enable the legacy catalogue.
Each actor owns its destination and point; mutable visitor state is not shared.
The old destination survives until the active target has released it.

`python3 scripts/test-reagent-vendor-source.py` exercises the actual selector with
native doubles, including missing/far/hostile/wrong-map vendors and separate actor
ownership. Spawn/catalogue presence is not live stock, path reachability or a
receipt: arrival and the purchase flow still recheck the actual creature, stock,
recipe, money and inventory. Live success remains unverified.

The spawn-based live trial accepted a target about 1,077 yards away, but reported
entry zero and no movement. The pinned `RpgTravelDestination::getEntry()` returns
zero, preventing the reagent activity lease from becoming valid. The reagent-only
destination subclass now exposes its actual entry; ordinary RPG destinations are
unchanged. The selector test models the native zero-returning base and checks
virtual dispatch through that base. This fixes identity propagation, not proof
of arrival, pathfinding or payment.

With vendor identity corrected, the next trial selected entry 29909 but remained
stationary. Source inspection found the reagent activity gate reused the quest
selector, which requires exactly two participant IDs; it rejected the configured
single buyer and invalidated the lease. Reagent activity now has its own strict
single-ID parser. Tests cover the selected actor, other actors, null/invalid
configuration, pair lists and overflow. The quest-pair selector is unchanged;
the one-buyer cap and native load/protected-activity gates remain in force.

The timestamped runtime diagnostic subsequently showed a valid reagent lease but
blocked general activity with a recent maximum tick above the 200 ms allowance
limit. Purchase-demand lookup now reports a read-only headroom hint from a fresh
native snapshot. The trial waits for that hint before claiming its one-trip
marker; missing, stale or overloaded readings do not consume the trip. Nearby
vendor purchases still use the separate consent/payment flow. This neither raises
the load limit nor guarantees headroom remains available after dispatch, and it
does not certify movement. The database connection is released before reading
the native snapshot. Lua and route tests cover overload, missing evidence and
recovery to admissible headroom without duplicate dispatch.

### Existing output before new production

The profession planner now subtracts the crafter's observed, unreserved output
from external demand before scheduling another craft. Fully covered demand is
reported as `existing_output_available`, not as delivery or fulfillment. Partial
shortages still respect native batch sizes. Native snapshots include tradeable
backpack/bag output as well as reagents; existing output requires an explicit
reserve, and bound, banked, equipped or quest-needed stock is excluded.

Self-replenishment marks shortages whose owner inventory was already deducted,
preventing double subtraction. Focused planner and native-observation tests cover
surplus, partial stock, reserves, protected stock and self-replenishment. This
does not implement stock transfer, certify provenance or prove an economic loop;
the separate capped purchase path is not changed by this planning correction.

### Reagent movement scheduling

Pinned travel movement has relevance 1, below ordinary RPG wandering/grinding at
3. A reagent-only multiplier raises that movement to 5 during a selected, valid
five-minute lease. Status updates (11) and target selection (6) remain higher.
Other actions and actors retain their original relevance. Protected quest/group/
human-master/combat work, expiry, acquired stock, changed target and overload
fall back to native scheduling. Native movement usefulness and pathfinding checks
still run; this is not a teleport, movement permission or a lease extension.

The compiled multiplier regression covers these boundaries. This corrects a
scheduling conflict visible in the pinned rules; live vendor arrival and the
separate CPU bottleneck remain unverified. A full native build and a fresh capped
trial are required before claiming it improves gameplay.

### Historical purchase recall

Private directed conversation now reads up to three of the soul's own settled
vendor purchases. A record must link the accepted single-buyer commitment,
dispatch, final settlement and independent native receipt, with matching hashes,
identities, revisions, inventory/payment deltas and historical settlement time.
Unsettled or inconsistent evidence yields no recall. A later session may recall
an old receipt without treating its expired dispatch as new permission.

The projection excludes other participants' experiences and explicitly separates
past purchases from current stock, crafting, earned provenance and auction sales.
It is not added to public/party chat. Optional database failure yields no purchase
memory rather than breaking delivery. Regression tests cover forged/mismatched,
future, expired-at-settlement, duplicate and missing evidence. Real cross-session
recall still requires a settled live purchase and a client conversation; the
complete memory/Inspector and economic-loop acceptance gates remain open.

### Inspecting settled purchase history

The authenticated Inspector provides **Inspect settled purchases** for each soul,
including offline souls. It uses the same validated projection as private recall:
at most three recent receipt candidates, received quantities, copper paid and
observation times. Rejected candidates are counted separately. An unavailable
database returns HTTP 503 and an unavailable state, not an empty-success result.
Responses are not cached; changing credentials or reloading the dashboard drops
stale replies, and an authentication failure clears the private view.

Focused route and DOM tests cover authentication, invalid soul IDs, empty history,
unavailable storage, rejected candidates and stale responses. Browser fixture
checks exercised empty, unavailable and successful-history rendering using the
real Inspector assets and synthetic data. These checks verify the interface, not
a live purchase or gameplay outcome. Live receipt recall, current inventory,
earned provenance, crafting and auction-sale certification remain separate gates.

### Reagent approach geometry

The native movement action spreads arrivals around a destination's radius.
The installed actor-owned reagent vendor already sets that radius to five yards;
it does not use the larger ordinary RPG radius. An active reagent lease now
limits the approach offset to two yards, adding margin inside interaction range
for its matching forced vendor target. This is an approach refinement, not a
verified cause or fix for the failed long-distance trial. Expired, invalid,
replaced and ordinary targets retain native spacing. This does not extend the
lease or bypass movement, pathfinding, collision, activity or purchase checks.
The compiled lease regression covers these boundaries and clock wraparound.
A native build and live arrival remain required; this does not resolve overload.

### Forced-trip deadline

Native `isActive()` returns early for a forced traveling target, before its
ordinary timeout. Reagent trips therefore set a separate five-minute deadline on
the owned target after copying it. Active, traveling and working checks expire
that target and clear its forced flag at the deadline. Replacing the target
clears the deadline; ordinary travel does not acquire one. The deadline never
rearms itself and uses wrap-safe elapsed time. This enables native target
selection after a failed trip; it does not retry a purchase, erase a one-shot
marker or establish successful replanning. Compiled regression checks cover
expiry, replacement, ordinary targets and clock wrap. Live recovery is still a
separate acceptance test.

### Read-only saved craft audit

Run `bun scripts/audit-craft-production.ts <commitment-uuid>` from the sidecar
directory using the operator's existing database environment. Set
`CHARACTERS_DATABASE` when the character schema is not `acore_characters`.
The command validates the historical dispatch, settlement and matching native
event, then compares all reagent and output totals in one consistent read-only
database snapshot. It includes carried/equipped stock and excludes bank, mail
and auction custody. No player names, host configuration or raw journals are
printed. Invalid or unavailable evidence exits nonzero with a redacted error.

`matches_receipt` is saved-balance corroboration only, not proof of the cast's
own database transaction. `differs_from_receipt` can mean delayed saving or
subsequent gameplay; it does not alone prove loss or justify retrying. Neither
result releases demand reservations, grants materials, retries native actions,
or certifies delivery or earning. Craft persistence callbacks and verified
buyer delivery remain unfinished. The unit suite covers split stacks, missing
output, stale balances, duplicate custody, changed owners and invalid receipts.

### Explicit production delivery

Migration `032_craft_delivery.sql` must precede the updated sidecar. Material
trade terms may name `craft_operation_id`; the bounded Lua trial accepts it via
`LIVING_WORLD_MATERIAL_TRADE_CRAFT_OPERATION_ID`. Omit it for an ordinary trade.
The server checks the full produced obligation, original producer/body,
intended buyer demand and exact item/count before reserving that obligation for
one trade dispatch. Partial delivery is not supported yet. Uncertain dispatch
retains this binding; neither expiry nor restart rearms it.

Only native trade completion with committed custody and payment corroboration
marks the obligation delivered, atomically with trade settlement. Delivered
capacity remains held until a newer native demand observation accounts for the
recipient's inventory. No demand quantities or game inventory are fabricated.
This closes an obligation, not item-level earned provenance: fungible stock can
change between crafting and delivery. It does not certify an auction sale,
recipient use, autonomous supplier discovery or rendezvous. Those live gates,
along with Inspector delivery projection, remain open.

### Outstanding delivery in memory and Inspector

The commitment Inspector now projects a craft's retained delivery obligation as
awaiting delivery, reserved-but-unconfirmed, or delivery recorded. The last
status requires matching production identity, intended buyer, trade dispatch,
committed receipt, settlement hashes/versions and exact item/payment deltas.
A changed or incomplete record yields unavailable obligation evidence, not
success. These remain historical records rather than current stock or earned
provenance certification.

Private economic recall includes the supplier's own obligation status and
prioritizes up to three outstanding deliveries over newer completed history.
It does not expose another soul's memory or authorize travel, repeat trades, or
promise a meeting. The native rendezvous action, autonomous negotiation and
live delivery/recall acceptance remain unfinished. No new movement or trade
gate is enabled by this projection.

### Native rendezvous travel leg — disabled, not certified

The pinned runtime installer includes an actor-owned meeting destination. The
native self-command is restricted to an exact private operation ID, two selected
bot bodies and one configured creature spawn. It rejects unrelated senders,
hostile or cross-map/phase destinations, protected forced travel, active quests,
groups, PvP, combat, casting and human-owned bots. It neither creates a group
nor trades, teleports, changes inventory, or certifies cooperation.

The leg uses normal non-forced native travel with a five-minute deadline and a
90-second no-progress cutoff; progress means at least two yards closer than the
previous best distance. Detours may therefore fail rather than loop forever.
Arrival within five yards now starts a 30-second waiting window. The native
travel multiplier suppresses MovementAction-derived actions while waiting;
combat, phase changes, loss of eligibility or leaving the radius interrupts it.
The overall five-minute deadline still applies. Wait expiry is not a completed
meeting or delivery. Operation and spawn identities remain on the native target
for later result transport. A retained actor-owned result prevents
another dispatch in that bot instance; this is not durable restart protection.
The native travel priority stays below target selection and status updates and
preserves the existing load/activity gates.

The cached native objective diagnostic includes a present meeting's operation,
spawn, leg state, last state-check time and current distance. The sidecar parses
these fields atomically and reports leg freshness separately from snapshot age.
A fresh snapshot containing an old waiting state is not fresh meeting evidence.
This read-only diagnostic neither advances the leg nor authorizes dispatch,
releases reservations, proves a bilateral meeting, or settles delivery.

The separate `native-rendezvous-result-v1` validator requires a single native
sample of both actors, bound to exact dispatch/commitment/boot/spawn identities.
Both actors must be freshly checked, eligible, waiting, within five yards of
the meeting point and each other, and in a shared phase before it reports a
meeting observation. Both legs ending is distinct from meeting successfully.
The authenticated `result` endpoint reconstructs the durable dispatch, checks
current sessions and journals the paired observation exactly once. Restart
retries acknowledge the existing result without refreshing its timestamp or
returning a new success claim. Isolated MySQL fixtures verify 20-way duplicate
ingestion, altered-result rejection and reservation retention. The native
producer and settlement authority remain unfinished; all ingestion outcomes
keep reservation-release and command authority false.

The native `Player:ReadRendezvousPair(peer, operation, spawn)` primitive now
returns both configured bots' states, positions and original check timestamps
in one synchronous call. It requires matching native travel identities and the
same map, and never advances either leg. The owning-map Lua callback must add
the confirmed soul/session identities and send the authenticated result; that
producer and its callback/threading verification are not yet implemented.
The pinned Lua-engine translation unit passed syntax compilation. This does
not prove a full native link, correct live scheduling, or a completed meeting.

Do not enable the rendezvous environment gates yet. Native compilation, durable
bilateral agreement and actor reservation, one-shot journal/marker dispatch,
restart reconciliation, a safe waiting state and result transport still need
implementation/verification before any live meeting trial. No production
overlay enables this capability. Parser/lifecycle fixtures and clean patch
application are not native movement or delivery proof.

The sidecar now recognizes exact two-participant rendezvous proposal terms and
has a pure bilateral observation validator. It binds the craft operation,
demand, item/count, meeting spawn/position, current actor identities and boot;
it rejects duplicate, stale, mismatched, cross-map/phase and over-range offers.
The native-only evidence store records each offer against the configured pair,
current boot, online sessions and body mappings. Retries acknowledge an exact
stored record without granting action authority; changed event contents fail.
The commitment authority requires matching recorded bilateral acceptances at
dispatch and a mandatory transactional obligation verifier. It supports
pre-dispatch expiry without requiring a still-online actor, but deliberately
does not authorize post-dispatch cancellation, completion or recovery yet.

The concrete commitment-store factory now installs the production obligation
verifier. It locks and checks the craft dispatch, fulfilled settlement, matching
native result, produced/unbound reservation, and fresh unsatisfied buyer demand.
Historical production can survive a boot change; current buyer demand cannot.
This justifies a meeting, not current supplier stock, payment or delivery.

Authenticated native transport now exposes only `evidence`, `propose`, `accept`
and `expire`, plus observation-only `result`, under
`/living-world/native/rendezvous/`. The sidecar-only
`LIVING_WORLD_RENDEZVOUS_SCOPE` is empty by default in both Compose overrides.
When supplied privately it must be a bounded JSON object matching
`RendezvousScopeSchema`: exact commitment and boot UUIDs, supplier/recipient
soul/body/generation identities, and craft/demand/item/count/meeting terms.
Both actors must already belong to the native evidence cohort. Invalid
configuration fails without echoing its contents. Do not commit live scopes.

The implementation now includes guarded dispatch, one-shot native sending,
paired observations, terminal-only failure reconciliation, and an atomic
meeting-to-trade reservation handoff. These are not proof of live delivery.
Leave the scope empty until the native build and capped runtime trial pass.
An accepted but undispatched agreement can use explicit pre-dispatch expiry;
an uncertain dispatch must not be expired or retried based on a timeout alone.

The bounded material trial consumes the agreement's first `meeting_observed`
callback when a rendezvous trial is configured. It checks exact actor sessions,
craft operation, item/count and demand, refreshes the buyer's observed recipe
deficit, then passes the meeting evidence to the normal material-trade flow.
It never falls back to ordinary acceptance while meeting reservations are held.
Expired evidence or changed demand stops before the one-shot marker or trade.
This caller is an explicitly configured experiment, not an autonomous job policy.
Installed native meetings now have a bounded activity allowance for the exact
authorized pair and owned destination. It expires with the travel/wait leg and
falls back to normal scheduling above the 200 ms world-update guard. It does not
admit other actors or displace a shared quest.
Every live leg observation also rechecks exact authorization and destination
ownership. Replacement or revocation permanently interrupts the leg; later
arrival cannot revive it or count as meeting progress. This does not release a
durable reservation or prove a partially sent peer command was cancelled.

The solo-work handoff preserves the quest log and inventory. It captures only an
unowned incomplete quest and replaces its selected objective with an in-memory
`PausedSoloQuest` variant carrying the exact meeting identity. Every ordinary
selection replaces that variant, so even same-tick changes invalidate resumption
without relying on timestamps. The travel multiplier suppresses autonomous
`new rpg` actions only while the meeting owns an active leg; combat and commands
retain their normal paths. On termination the one-shot pause is consumed. Only
an unchanged marker, eligible solo actor and still-incomplete quest may resume.
The native planner recomputes the objective, route and progress timers instead
of restoring stale coordinates. Protected actors return to ordinary scheduling
without resuming the old objective. Restart loses the in-memory pause and never
replays dispatch. Focused policy tests cover replacement, completion, protection
and restart; native integration and live travel/resumption remain release gates.

The disabled-by-default `35_rendezvous_trial.lua` supplies the live entrypoint.
An operator's private worldserver overlay must explicitly set
`AI_MMO_RENDEZVOUS_TRIAL_ENABLED=1`, `AI_MMO_RENDEZVOUS_TRIAL_ID` and
`AI_MMO_RENDEZVOUS_DEADLINE_UNIX` (at most one hour after startup), together with
the native exact-pair/spawn gates. After boot and actor registration, atomically
place a private `ai-mmo-rendezvous-<trial UUID>.json` in the mounted logs directory.
Its fields are `operation_id`, `scope` (the exact sidecar `RendezvousScopeSchema`),
`expires_ms` (at most five minutes ahead), and `decisions` mapping each soul ID
string to its controller's explicit `meet` decision. Never synthesize decisions
from nearby presence or roleplay. A missing manifest waits; an invalid or retired
manifest stops. A persistent controller `.once` directory prevents restarting
an uncertain agreement. Keep both manifest and markers private and untracked;
do not remove markers to retry. This runner does not enable autonomous jobs.
The material-trade Lua test composes this real caller with the real trade
coordinator through demand observation, both offers, atomic handoff, dispatch,
persisted-result publication and settlement. Native APIs and HTTP responses are
test doubles: a passing test does not certify a live transfer. The agreement
test also verifies that later caller mutations cannot change delivery terms and
that a delivery-handler exception does not hide the meeting observation.
`sidecar/scripts/test-rendezvous-db.ts` exercises the concrete production
agreement factory against an isolated MySQL database with synthetic craft and
demand history. Its 20-way evidence, acceptance and dispatch retries each
produce one durable write. Recreating the store after the deadline preserves
both uncertain reservations and rejects replay/expiry. The script requires a
new `ai_mmo_rendezvous_test_...` database name and drops only the database it
created, including on failure. Never point fixture scripts at realm data.
This verifies database coordination, not native movement or live gameplay.
Existing pre-dispatch expiry / post-dispatch uncertainty rules remain unchanged.
