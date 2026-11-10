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

## Coordination, native time and snapshots (F4, F5, F21)

Forever only; 3.3.5 keeps `06_playerbot_coordination.lua`, `13_native_time.lua`,
`06_native_activity_audit.lua` and the port-8888 snapshot reader (it never hands
`coordination`, `native_time` or `activity_audit` to the sidecar).

- Group `player.chat` (`party|raid|battleground`, any speaker incl. PlayerbotV2 bots'
  own party/raid lines): `members`, `audience` (online members in the speaker's
  team/map/instance), `scope` = `map:instance:leader`, `chat_observation =
  {team, leader, leader_chat, bots: [{guid, name, generation, battleground}]}`.
- Reader `coordination_context {speaker, command?, quest_id?}`: `scoped` (cohort),
  `binding {snapshot, observed_at_ms}` for `do follow` / `do attack my target`, and
  bot / speaker / group facts (role and tank from PlayerbotV2's own role).
- `bot.coordinate` adds `intent`, `objective`, `correlation_id`, `binding_required`.
  `command` is the 3.3.5 closed vocabulary; the engine maps it to PlayerbotV2 and
  answers `ok` = native action returned (never completion). It emits
  `coordination.outcome` `issued|rejected` at once, then `completed|timeout` from
  12 x 500 ms polling, and for bound follow/attack one frozen `coordination.witness`
  from 94 x 500 ms polling. `bot.group_chat` adds `members` (recipients observed with
  the callout). `group.set_leader.require = {speaker_leader, map, instance, members[],
  dungeon, max_members}`; result data `{changed, observed, before, after}`.
- `native.time {player, rows[]}`: every completed native-update-intervals-v5 bucket of
  a cohort body (four bodies per second); the sidecar records each row once.
  Reader `native_time` returns the same rows.
- Readers `objective`, `activity`, `quest_cancellation` return `{observed_at_ms, text}`
  with the exact 3.3.5 line; with `AI_MMO_CORE_DIALECT=forever` the sidecar's
  `readNative*` functions read them through `soul.observe`.
- `BotState` adds `alive`, `bg_queued`, `bg_instance`, `bg_type` for the activity audit.
