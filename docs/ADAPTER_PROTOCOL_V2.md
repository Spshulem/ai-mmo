# Unified soul adapter — protocol v2

v2 extends v1 (`docs/UNIFIED_SOUL_ADAPTER.md`); every v1 event and action keeps its
meaning. v2 adds what the 3.3.5 realm's continuous-soul stack needs: process identity,
login generations, read-only native observations, and fenced, exactly-once native
leases with engine-owned completion tracking.

## Identity

- `adapter.hello` gains `boot_id` (UUID minted once per world-server process) and
  `protocol: 2`. The sidecar answers `adapter.config` as before.
- Every `PlayerRef` gains `generation` (uint, per-character login epoch: incremented on
  each login of that guid in this boot) and `team` (0 Alliance, 1 Horde).
- `actor.session {player, soul_id?, online, generation, native_generation, observed_ms}`
  is emitted on login, logout, and every 5 s for bodies in `adapter.config.cohort_guids`.
  `native_generation` is the bot engine's own body epoch (PlayerbotV2 BotAI instance id;
  mod-playerbots PlayerbotAI generation).

## Observations (read-only)

Action `soul.observe {guid, generation, kinds: string[], params?: object}`, acked.

The engine runs each named reader for the current body and answers
`action.result {ok, data: {[kind]: object}}`. It fails with `actor_unavailable` (not in
world) or `stale_generation` (generation differs). Readers never mutate state. Each
reader returns `observed_at_ms` and, where it has one, `snapshot` — a canonical string
the engine can recompute later to fence a lease (same format on both realms).

Reader catalogue (one row per kind; owned by the family that defines it):

| kind | family | params |
|---|---|---|
| `chat_context` | F2 | `{peer}` |
| `chat_authority` | F1 | — |
| `chat_peer` | F2 | `{min, max}` |
| `coordination_context` | F4 | `{speaker}` |
| `native_time` | F5 | — |
| `quest_snapshot` | F6 | `{quest_hints[], observe_*}` |
| `quest_pair` | F6 | `{peer}` |
| `quest_counters` | F6 | `{quest_id}` |
| `owned_quest` | F6 | — |
| `dungeon_readiness`, `dungeon_instance`, `dungeon_encounter`, `dungeon_loot` | F7–F10 | per family |
| `gathering_nodes` | F11 | `{range, max}` |
| `auction_listing_quote`, `auction_lot_route`, `mailbox_route`, `auction_purchase_offer`, `auction_pickup_offer`, `auction_collection_offer`, `auction_witness` | F12 | per family |
| `craft_inventory`, `item_holdings`, `trainer_quote`, `reagent_quote`, `nearby_npcs`, `body_ready`, `stack_candidates` | F13–F15 | per family |
| `meeting_site_candidates`, `meeting_site`, `rendezvous_readiness`, `delivery_stock` | F16 | per family |
| `duel_peers` | F17 | `{range, max}` |
| `warsong_idle`, `warsong_opportunity` | F18 | — |
| `recovery_state` | F19 | — |
| `party_departure_opportunity` | F20 | — |
| `objective`, `activity`, `quest_cancellation` | F21 | — |

## Leases (exactly-once native work)

`fence = {boot_id, guid, generation, native_generation?, snapshot?, expires_at_ms}`

- `soul.lease.start {lease_id (uuid), adapter, fence, params}`, acked.
  The engine admits it only if: `boot_id` is this process, the body is in world, its
  generation and native generation equal the fence, the reader's freshly recomputed
  `snapshot` equals `fence.snapshot` (when given), and `now < expires_at_ms`. `lease_id`
  is tombstoned for the rest of the boot; a repeat fails `duplicate_lease`. On admit the
  engine calls the family's native admission exactly once and answers
  `ok: true, data: {admitted, native_reason, immediate?}`. `ok` means admitted, not done.
  Failures: `stale_boot`, `actor_unavailable`, `stale_generation`, `snapshot_mismatch`,
  `expired`, `duplicate_lease`, `native_denied` (+ `data.native_reason`).
- `soul.lease.step {lease_id, step, params, expires_at_ms}`, acked: a further stage of an
  admitted lease (`dispatch`, `consume_ack`, `cast`, `approach`, `melee`, `end_trip`, …).
  Rejected with `wrong_phase` if the lease is not in the phase the step needs.
- `soul.lease.cancel {lease_id, reason}`: idempotent native cancel/revoke.
- Event `lease.update {lease_id, adapter, guid, generation, phase, terminal: bool, reason?,
  observed_at_ms, receipt: object}`. The engine owns polling and emits one on every
  native phase change and exactly one terminal (`completed|failed|cancelled|expired|revoked|denied`),
  including after `expires_at_ms + grace` with `phase: expired`. `receipt` carries the
  native fields verbatim. The engine never retries native work.

Lease adapters are defined by the families (quest_activity, quest_acquire,
quest_pair_focus, quest_cancel, gather, return_home, leave_instance, leave_party,
duel_pair, warsong_queue, dungeon_preparation, dungeon_encounter, dungeon_loot,
train_recipe, buy_reagent, reagent_travel, craft, stack_prepare, material_trade,
rendezvous_permit, rendezvous_pair, auction_trip, mailbox_trip, auction_list,
auction_buy, auction_pickup, auction_collect).

## New events

| kind | payload |
|---|---|
| `duel.event` | `{phase: requested|started|ended, challenger, target, end_type?}` |
| `player.loot_item` | `{player, item_guid, entry, count, stack_count, bag, slot}` |
| `coordination.outcome` | `{bot, speaker, correlation_id, intent, command, outcome, moved, in_combat, target_guid?, map, instance}` |
| `coordination.witness` | `{decision_id, bot, peer, kind: attack|follow, native_witness}` |
| `native.time` | `{player, rows[]}` |
| `chat.delivery` | `{delivery_id|decision_id, outcome, native_witness?}` |
| `soul.observation` | `{player, kind, observed_at_ms, data}` (engine-initiated reads) |

Extended v1 events: `player.chat` gains channels `raid|battleground|general|lfg`,
`selected_guid`, `speaker_is_leader`, `audience: guid[]`, `scope`, `chat_observation`;
`player.quest_accept|quest_complete` gain `level`, `xp`, `lease_id?`; kill/level/quest
events gain `witnesses {captured_at_ms, instance, phase, character_guids[], creature_guids[]}`.

## New actions

| kind | semantics |
|---|---|
| `bot.directed_chat {bot, to, channel: say|whisper, text, decision_id, fence}` | Witnessed directed chat; `say` also requires the human to still have the bot selected within 25 yd; returns the witness |
| `bot.group_chat {bot, channel: party|raid|battleground, text}` | Group chat to live members |
| `bot.coordinate {bot, speaker, command, decision_id?, binding?, expires_at_ms?}` | Closed tactical vocabulary; engine polls completion and witnesses, emits `coordination.*` |
| `group.set_leader {group_of, leader, require}` | Prechecked leader change |
| `group.invite {leader, member}`, `group.remove {player}` | Native group membership |
| `bot.duel_challenge {bot, target, decision_id}` | Duel request within 15 yd, both alive, out of combat |

## Engine reflexes (never sidecar)

Native readers and snapshot hashing, fence checks, per-boot lease tombstones, motors,
completion pollers, synthetic-say dedup, witnesses, durable consume-before-dispatch
markers.

## Implementation notes (generic foundation)

| piece | 3.3.5 (Lua) | Forever (C++) | sidecar |
|---|---|---|---|
| identity, sessions, witnesses | `lua/scripts/01_soul_adapter.lua` | `AiSoulAdapter.cpp` | `src/adapter/protocol.ts` |
| readers, leases | `lua/scripts/01_soul_adapter_v2.lua` | `AiSoulLeases.h` (engine-free) + `AiSoulAdapter.cpp` | `src/adapter/v2.ts` (`observe`, `lease`, `fenceFor`) |

- `boot_id`: one per Lua state on 3.3.5 (a script reload is a new boot), one per
  worldserver on Forever. A new `boot_id` drops sidecar lease handles of the old one.
- `native_generation`: Forever uses the PlayerbotV2 BotAI instance serial added by
  `runtime/forever/patches/0002-playerbot-v2-bot-instance-serial.patch` (PlayerbotV2
  has no per-instance id); 3.3.5 counts bot logins (ALE cannot see PlayerbotAI).
  Humans report 0. Forever sends the login `actor.session` one world tick after login
  so the BotAI is registered.
- `adapter.config.cohort_guids` (default empty; sidecar env
  `AI_MMO_ADAPTER_COHORT_GUIDS`) selects the 5 s session heartbeat.
- `witnesses` are attached for humans and cohort bodies only; soul creatures are the
  `adapter.config` spawn ids. Phase is the 3.3.5 phase mask / Forever's lowest phase id.
- `coordination.witness.kind` and `soul.observation.kind` are sent as `witness_kind` and
  `observation_kind` (`kind` is the event tag).
- `body` reader snapshot: `body|map=M|instance=I|phase=P|alive=0/1|level=L`.
- Extra errors: `unknown_reader`, `reader_error`, `unknown_adapter`, `unknown_lease`,
  `lease_terminal`, `unknown_step`, `lease_capacity`, `engine_error`. Every start attempt
  tombstones its id (also rejected ones); a cancel for an unknown id tombstones it too.
  `native_denied` is followed by a `denied` terminal. The engine revokes a lease whose
  body left the world or changed generation, and expires it at `expires_at_ms + grace`
  (5 s default), calling the adapter's native cancel; adapter exceptions end it `failed`.
- Test-only lease adapter `wait`: `params.ms`, step `extend {ms}` in phase `waiting`.

Registering a family's pieces:

```lua
AI_MMO.adapter.register_reader("quest_snapshot", function(player, params, call) return { snapshot = "..." } end)
AI_MMO.adapter.register_lease_adapter("quest_activity", { reader = "quest_snapshot", grace_ms = 5000,
    admit = function(lease, params) return { admitted = true, native_reason = "ok", phase = "admitted" } end,
    steps = { dispatch = { phases = { "admitted" }, run = function(lease, params) return { ok = true, phase = "running" } end } },
    poll = function(lease, now_ms) return nil or { phase = "completed", terminal = true, receipt = {} } end,
    cancel = function(lease, reason) end })
```

```cpp
auto& p = AiSoul::Adapter::Instance().Protocol();
p.RegisterReader("quest_snapshot", [](AiSoul::ReaderCall const& c) { AiSoul::ReaderResult r; /* r.json, r.snapshot */ return r; });
AiSoul::LeaseAdapterSpec spec;           // class QuestLease : public AiSoul::NativeLease { Admit, Step, Poll, Cancel }
spec.reader = "quest_snapshot";
spec.steps = { { "dispatch", { "admitted" } } };
spec.make = [] { return std::make_unique<QuestLease>(); };
p.RegisterLeaseAdapter("quest_activity", std::move(spec));
```

## Soul lease (PlayerbotV2 external commitment slot)

`runtime/forever/patches/0005-playerbot-v2-soul-lease.patch` gives every PlayerbotV2 `BotAI`
one external commitment slot (`Bot/SoulLease.h`, `BotAI::soul_lease()`). While the slot is
held, PlayerbotV2's autonomous behaviour of the held classes does not run for that body and
the holder drives it through `Playerbot::API` on the world thread. A new login is a new
`BotAI` with an empty slot, so a hold never outlives the body (the lease fence revokes it too).

| class | suppresses |
|---|---|
| `quest` | quest pick / pursue / accept / turn-in / abandon, hub walks |
| `grind` | out-of-combat target choice (grind, sight pulls, the autoact cascade) |
| `loot` | loot drain, corpse and chest looting (group rolls are not suppressed) |
| `gather` | herb / mining nodes |
| `errand` | vendor, repair, mail, auction, bank, trainer, guild, craft orders |
| `social` | town / gate duels, duel and invite auto-accept (a duel request is declined), recruiting, LFG yells |
| `queue` | BG / LFG queue filler and group builders (`Pool::FreeFactsOf`), port / proposal accept, requeue |
| `recovery` | hearthstone, homebind, death release / corpse run (`BotAI::tick` Dead state) |
| `travel` | far travel, taxis, portals, transports, self teleports |
| `owner_catch_up` | owner flights, owner trail, catch-up teleport (`ForEachBotWithOwner`), rejoin rules |
| `wander` | wander, idle-watch walks, spawner walk orders, town errands, inn rest, rpg visits |
| `motor` | the whole bot tick, except fighting back and dying |

Never suppressed: survival, upkeep (food, buffs, heals, rez), combat against attackers,
owner orders, group loot rolls, dungeon / battleground group play. Idle rules are classified
once by name (`SoulLease::ClassOfIdleRule`, applied in `IdleRuleRegistry::tick`).

Holds are taken by AiSoulBridge lease adapters (`AiSoulLeaseGate.h`):

```cpp
class MyLease : public AiSoul::SoulHeldLease {          // releases on terminal, cancel and destruction
    AdmitResult Admit(LeaseCall const& c, std::string const& params) override {
        if (auto denied = TakeHold(c, AiSoul::SoulClass::kLeaseDefault | AiSoul::SoulClass::kMotor))
            return *denied;                              // native_denied: soul_lease_held | no_bot_ai | invalid_holder
        Playerbot::API(c.body).move_to(x, y, z);        // drive the body
        ...
    }
    std::optional<LeaseOutcome> Poll(LeaseCall const& c) override {
        if (done) return Terminal("completed", "reason", receiptJson);
        return std::nullopt;
    }
    void Cancel(LeaseCall const&, std::string const&) override { DropHold(); }
};
```

`AcquireSoulHold(body, holder, reason, mask)` / `ReleaseSoulHold(guid, holder)` /
`QuerySoulHold(guid)` / `SoulSuppressed(guid)` / `SoulHeldByOther(guid, holder)` are the free
functions behind it. One holder per body: a second lease on a held body is denied
`soul_lease_held`, which also stands in for the 3.3.5 mutual-exclusion checks between native
motors (instance exit, auction travel, rendezvous, reagent travel, owned quest, soul duel,
gathering). `kLeaseDefault` is every class but `motor`; adapters that move the body add `motor`.

**Standing fence.** `adapter.config.soul_fence {enabled, classes[]}` (Forever only): every
unleased soul-mapped bot (`Bridge::IsSoulBot`) not in a battleground or its queue gets the
fence mask, re-applied every 2 s. It is the counterpart of the 3.3.5 realm's
`rpg do quest fence` (`-new rpg`): default classes `quest,grind,errand,travel,wander`
(sidecar `AI_MMO_SOUL_FENCE_CLASSES`), enabled while `AI_MMO_CONTINUOUS_SOUL_EXECUTION_ENABLED=1`.
Families that need more (gathering, duels, PvP queue filler) add their class to the list.

`adapter.config.soul_execution {enabled, party_departure, party_departure_guids[]}` carries
the 3.3.5 engine switches (`AI_MMO_CONTINUOUS_SOUL_EXECUTION_ENABLED`,
`AI_MMO_SOUL_PARTY_DEPARTURE_ENABLED`, `AI_MMO_SOUL_PARTY_DEPARTURE_GUIDS`) from the sidecar;
the bodies are the continuous-life cohort's soul-mapped characters (`soul_playerbot`).
Forever's `cohort_guids` is likewise the soul-mapped bodies of the living-world and
continuous-life cohorts; the 3.3.5 realm keeps `AI_MMO_ADAPTER_COHORT_GUIDS`.

**Transit.** A far teleport takes the same login out of the world for a moment. The lease core
keeps such a lease (`BodyState.in_transit`): no Poll or Step (`actor_in_transit`) until it
lands, expiry still applies; observe and start answer `actor_unavailable`.

## F19 recovery / instance exit

Reader `recovery_state` (params `{adapter?}`): `{map_id, instance_id, generation, home_map_id,
native_generation, in_dungeon, grouped, can_return_home, at_home, exit?: {trigger_id,
destination_map_id, distance_yards}, exit_receipt?: {lease_id, phase, trigger_id,
destination_map_id}}` (sidecar `RecoveryObservationSchema`). `can_return_home`: a PlayerbotV2
world bot (no owner), alive, out of combat, not casting, ungrouped, no trade / flight /
teleport / battleground / queue, inside a dungeon instance, hearthstone 6948 usable and its
spell 8690 ready, no other soul hold, world tick ≤ 1 s and p95 ≤ 1.5 s. `exit`: the nearest
area trigger on the dungeon map that teleports to an open-world map and has a walkable path
segment. Snapshot `recovery|map=|instance=|home=|native=|dungeon=|grouped=` plus
`|can_return_home=` (return_home) or `|exit=T>D` (leave_instance).

| lease | params | admission | completion (the engine's) |
|---|---|---|---|
| `return_home` | `{adapter, map_id, instance_id, native_generation}` | expiry ≤ 60 s, `can_return_home`, same map/instance/native; hold `lease+motor`; hearthstone through `API::hearth` (the normal item use) and the 8690 cast observed, else `native_denied native_use_rejected` | home map, no instance, ungrouped, within 20 yd of the bind point → `completed native_home_arrival`; at `expires_at_ms` → `failed arrival_not_observed` |
| `leave_instance` | `{adapter, map_id, instance_id, native_generation, trigger_id}` | expiry ≤ 300 s, the observed exit is still `trigger_id`; hold `lease+motor` | walks path segments (`API::move_to`, ≤ 32 segments, 60 s without 2 yd progress fails), crosses with `API::enter_area_trigger`; the receipt `completed` on the destination map, out of the instance, ungrouped → `completed native_exit_arrival`; a failed motor → `failed native_exit_failed`; at expiry → `failed arrival_not_observed` |

Terminal receipts: `{recovery: <recovery_state at the terminal>, recovery_adapter,
origin_home_map_id?}`. The sidecar (`adapter/recovery.ts`) maps them to `recovery.completed |
recovery.failed` life events; a denied start is `native_use_rejected`, a changed fence
`native_state_changed`, and a revoke (relog, restart) is indeterminate (no event).

## F20 party departure / absence

Reader `party_departure_opportunity`: `{available}` and, when available,
`{character_guid, native_generation, group_guid, member_count, map_id, instance_id,
phase_mask, execution_available, lfg_party, deserter_possible, evidence_source}`
(`phase_mask` is Forever's lowest phase id, 0 when unphased). Available only for a selected
body (`soul_execution.party_departure_guids`) in a 3-40 member group where every member is an
online, unowned PlayerbotV2 bot out of combat (a live human's group is never left), the body
idle (alive, not moving / casting / looting / trading / duelling / teleporting, no BG or queue,
no other soul hold), world load ready, outside a dungeon. Snapshot `party|group=|members=|map=|
instance=|phase=|native=|lfg=|deserter=|travel=0`.

Lease `leave_party` (params `{group_guid, native_generation, map_id, instance_id, phase_mask,
member_count}`, expiry ≤ 30 s): rechecks the opportunity, consumes the lease in the body's
ledger, leaves through the normal `CMSG_LEAVE_GROUP` handler, and finishes at once with the
membership receipt (sidecar `PartyDepartureReceiptSchema`): `completed native_self_departure`
when the body left and every other member stayed, else `failed
native_self_departure_unconfirmed`.

Party absence (`AiSoulBridge.PartyAbsence.Enable`, default 1): an unowned world bot in an
ordinary 2-5 member party with a human member leaves it (normal leave handler, at most every
30 s) once every human has been offline for five minutes; never while one is online, never
mid-fight. Bot parties survive restarts and relogs with `PlayerbotV2.AiMmo.PreserveBotParties = 1`
(the 3.3.5 `preserve-party-login`; raids, LFG, BG and BF groups are still purged).

## Sidecar families

| feature | controller | 3.3.5 source |
|---|---|---|
| `native_sessions` | `controllers/native-sessions.ts`: boot registration on `adapter.hello`, cohort manifest, mapping verification, `actor.session` → `/living-world/native/session` | `09_native_sessions.lua` |
| `soul_progress` | `soul-progress.ts`: leveling goals and the 15-minute stall tracker; `player.quest_complete` (the reward) → `quest.completed` life event | `07_soul_progress.lua` |
| `continuous_life` | `continuous-life.ts`: candidate poll, claims, due `quest.snapshot` publication | `13_continuous_quest_execution.lua` (dispatch loop) |
| (part of continuous_life) | `recovery.ts`, `party-departure.ts` | `12_continuous_recovery.lua`, `12_continuous_party_departure.lua` |

`life-events.ts` `enqueueLifeEvent(ctx, actor, soul, kind, dedupe, payload, nativeOccurred?)`
is the bounded delivery FIFO of `07_soul_progress.lua` (512 events, one in flight, exact
retries ≤ 10, 4xx dropped) for every family's native life events. The life hub's
registration points: `lifeHub.claimers.set(adapter, claim)`, `lifeHub.revokers.set(adapter,
revoke)`, `lifeHub.contributors.push({readers?, contribute})` (snapshot payload fields).

Forever's `world.snapshot` bots also carry `xp`, `in_battleground`, `in_bg_queue`,
`in_dungeon`; `player.quest_complete` is the quest reward (Player::RewardQuest, as 3.3.5's
event 54) and is emitted for humans and soul-mapped bots.
