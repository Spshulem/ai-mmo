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

## Chat families (F1 soul chat authority, F2 directed chat/delivery/audience, F3 group permits)

Ported from `lua/scripts/{01_chat_runtime,02_soul_authority,playerbot_bridge,playerbot_group,
bot_social,bot_alive_chat,05_soul_duel,08_community_audit,09_continuous_social_callout}.lua`,
`runtime/native/AiMmoSoulAuthority.h`, `AiMmoChatDeliveryLua.h` and the chat patches. On Forever the
decisions run in sidecar controllers (`bot_chat`, `group`, `social`, `public_chat`, `social_callout`);
the engine pieces live in `AiSoulChat.{h,cpp}` and patch `0003`.

Common definitions (engine side, both realms use the same strings):

- **scope** `team:map:instance:phase:zone` (3.3.5: phase mask; Forever: `PhaseOf`, the lowest phase id).
- **near(a, b, r)**: same scope and distance ≤ r.
- **shares(a, b)** (General, channel id 1): both in world, same team/map/instance/phase/zone, neither
  ignores the other, and both may speak in the joined General channel (member, not muted, voiced or
  moderator when the channel is moderated, `CanSpeak()`).
- **enrolled** (engine): the body's guid is in `AI_MMO_SOUL_AUTHORITY_CHAT_GUIDS`. The sidecar routes a
  mapped bot through soul authority when `AI_MMO_CONTINUOUS_SOUL_EXECUTION_ENABLED=1` or its guid is in
  that list (same as 3.3.5); a body that is not enrolled natively answers `chat_authority.ledger = null`.
- **chat cohort** (engine): `AI_MMO_SOUL_AUTONOMOUS_DUEL_GUIDS`, exactly `AI_MMO_FIXED_COHORT_SIZE` ids
  (`AiMmoContinuousDuel::Cohort`). Only cohort bots produce a `chat_context`.
- **chat ledger generation**: per body login, a process-wide counter (3.3.5: the per-`Player`
  `soulChatAuthority` ledger generation). Humans have one too.

Readers (body = the bot that answers):

| kind | params | data |
|---|---|---|
| `chat_authority` | `{peer}` | `{observed_at_ms, enrolled, ledger: string\|null, snapshot, peer_is_bot, peer_alive, bot_alive, peer_in_combat, bot_in_combat, near15, near25, peer_selected_guid, group: {grouped, bot_in_other_group, sender_is_leader, allow_all_proven, in_lfg, in_dungeon, member_count}}` |
| `chat_context` | `{peer, channel: whisper\|say}` | `{ready: false, observed_at_ms}` or `{ready: true, format: "native-directed-chat-context-v1", boot_id, channel, snapshot, character_guid, native_generation, recipient_guid, recipient_native_generation, map_id, instance_id, phase_mask, recipient_map_id, recipient_instance_id, recipient_phase_mask, observed_at_ms}` |
| `chat_peer` | `{min, max}` | `{observed_at_ms, peers: [{guid, distance}]}`: other bots a `bot.select_peer` would accept, `min ≤ d ≤ max` (max ≤ 25), nearest first, ≤ 16 |
| `chat_audience` | `{peers: guid[] ≤ 64}` | `{observed_at_ms, scope, can_say, in_group, attending: false, shares: guid[]}`: `can_say` = shares(body, body); `shares` = the peers that share General with the body |

- `chat_authority.snapshot` is `02_soul_authority.lua`'s `A.snapshot(p, b)` with p = peer, b = body:
  `scope(p)|scope(b)|p|b|alive(p)|alive(b)|combat(p)|combat(b)|grouped|bot_in_other_group|sender_is_leader|allow_all_proven|leader|selected|members|near15|near25`,
  booleans `true`/`false`, `leader` the low guid of b's group leader (0), `selected` p's selected
  player low guid (0), `members` b's group member low guids ascending, comma separated.
- `chat_context.snapshot` is `boot:channel:sender:native_gen:recipient:recipient_native_gen:map:instance:phase:rmap:rinstance:rphase`
  (`AiMmoChatDelivery::Snapshot`). `ready` follows `AiMmoChatDelivery::Ready`: body is a cohort bot that
  can speak; whisper needs the recipient to accept whispers and not ignore the body; say needs same
  team/map/instance, shared phase, ≤ 25 yd, recipient can see the body. Forever reports `phase_mask` as
  the lowest phase id, `1` when unphased. The sidecar adds `actor_generation` and drops `ready` before
  sending it as `chat_observation`.

Actions:

| kind | semantics |
|---|---|
| `bot.directed_chat {bot, to, channel, text, decision_id, fence: {snapshot, observed_at_ms, authority_snapshot?}}`, acked | `SendSoulDirectedChat`: valid uuid, text 1..500, `now - observed_at_ms < 60000`, ready, recomputed `chat_context.snapshot` equal; `say` also needs `to` to have `bot` selected within 25 yd (same scope); `authority_snapshot`, when given, must equal the recomputed `chat_authority(peer = to)` snapshot. Whisper = a whisper packet to `to` only (no chat hooks); say = public `Say`. `data` = the witness: `chat_context` fields with `format: "native-directed-chat-delivery-v1"`, `decision_id`, `evidence_source: native_target_whisper_packet\|native_public_say_dispatch`, `client_read_verified: false`. Errors `invalid_decision`, `invalid_text`, `stale_observation`, `not_ready`, `snapshot_mismatch`, `not_selected`, `authority_changed` |
| `bot.select_peer {bot, peer}`, acked | `SelectSoulChatPeer`: both bots, alive, out of combat, same team/map/instance/phase, ≤ 25 yd; sets the body's selection to the peer. Error `peer_ineligible` |
| `bot.say {bot, text, selected_by?}` | with `selected_by`, delivered only while that player has the bot selected within 25 yd (same scope); error `not_selected` |
| `bot.whisper {bot, to, text}` | non-reentrant whisper packet; error `whisper_ineligible` when `to` does not accept whispers or ignores the bot (`mod-ale-whisper-eligibility`) |
| `bot.channel {bot, channel: general, ...}` | `Channel::Say` in the bot's joined General only when shares(bot, bot); error `cannot_say` / `channel_unavailable`. Success `data: {scope, audience: guid[] ≤ 400}`: the bot and every player sharing General with it |
| `bot.group {..., soul_decision_id?, snapshot?}`, acked when `soul_decision_id` is set | answers `data: {status: dispatched\|guidance\|busy\|rejected\|failed, reason?}`. An enrolled bot runs a command only with a fresh `soul_decision_id`: the bridge ledger `Begin`s it (one shot, tombstoned for the body's login), the sender is another live, alive, same-team player, neither in combat, and `snapshot` (when given) equals the recomputed `chat_authority(peer = sender)` snapshot; else `failed` with reason `soul_native_permit_rejected` (3.3.5 `send_command` failure; `group.outcome` `rejected` and the rejected-before-dispatch whisper) |
| `bot.duel_challenge {bot, target, decision_id}`, acked | near(bot, target, 15), both alive, out of combat: the bot casts Duel (7266) on the target. `ok` is a cast attempt, not a request; `duel.event` is the receipt. Errors `invalid_decision`, `target_unavailable`, `duel_ineligible`; `data: {cast_result}` (SpellCastResult) |

`bot.group` completion contract (`playerbot_group.lua` `begin_poll`, both realms): one pending command
per (sender, bot) pair (a second is `busy` and reported `rejected`); a command-less plan reports
`completed` unless `grouped`/`ungrouped` contradicts the observed state (`rejected`); the engine polls every
250 ms for `clamp(timeout_ms, 500, 5000)`: `grouped` (sender and bot share a group), `ungrouped`,
`party_filled` (≥ 5 members), `following` (grouped, sender leads, bot within 8 yd or 2 yd closer than at
dispatch), `follow_after_group` (once grouped under a proven leader the engine issues follow, then waits
for `following`). It emits `group.outcome` (`completed`/`timeout`/`rejected`, now with `decision_id`) and
whispers the sender `[Party] complete — N/5 members; Group Finder=yes|no; dungeon=yes|no.`, `[Party] timed
out with observed state …`, or `[Party] the bounded Playerbots command was rejected before dispatch.`

Events: `player.chat` `general` is a human's line in General (channel id 1) with `scope` and
`audience` (≤ 400, speaker included); `say`/`whisper` carry `scope` and `selected_guid`. Every
`PlayerRef` may carry `instance` and `phase`; `world.snapshot` humans carry `in_group`.
`duel.event` comes from `OnDuelRequest(target, challenger)` (`requested`), `OnDuelStart(a, b)`
(`started`, challenger = a), `OnDuelEnd(winner, loser, type)` (`ended`, challenger = winner, target =
loser, `end_type` `won|fled|interrupted`).

Command gate (patch `0003`): `BotCommandParser::SetExternalCommandGateFn`. For an enrolled body
PlayerbotV2 never runs its own parser: whispers skip `BotCommandParser::Dispatch` and the whisper
reactor, and `DispatchSingle` (party `;` lines, bare party orders, addressed squad lines, add-on orders)
refuses the body. Approved soul commands reach PlayerbotV2 only through `Bridge::DispatchGroupAction`.

Forever engine notes (`AiSoulChat.{h,cpp}`, `AiSoulChatCore.h`, patch `0003`):

- Soul-permitted commands (ledger allowlist) are `invite`, `accept`, `follow`, `leave`: PlayerbotV2's `accept`
  is 3.3.5's `lfg 5`. An enrolled bot never runs `lfg_fill` or `setrole …` (no permit can name them).
  `follow` also needs `allow_all_proven` (mod-playerbots: `follow` is not an unsecured command); `invite`,
  `accept`, `leave` are unsecured. Ledger `Begin`/`Enqueue`/`End`/`Consume` run in one call around the
  `Playerbot::API` command.
- `bot.group` replies: `ok` is true for `dispatched` and `guidance`; otherwise `error` is the reason (or the
  status) and `data` still carries `{status, reason}`. Reasons: `target_unavailable`, `unverified_bot`
  (sender is a bot or the bot is not a mapped soul), `command_not_allowed`, `pending` (`busy`),
  `soul_native_permit_rejected`, `native_command_refused` (PlayerbotV2 refused; same outcome/whisper as a
  rejected dispatch). `setrole …` completes at once. A pending command whose sender or bot leaves the world
  ends without an outcome (3.3.5: the poll stops with its actors).
- `member_count` and `chat_authority.snapshot` members count the group members online (ALE `Group:GetMembers`);
  the counted group is the shared one, else the bot's, else the sender's.
- `Channel::CanSay`: member, not muted, `WorldSession::CanSpeak()`. TrinityCore master has no moderated-channel
  mode (`Channel::Say` checks only membership and mute), so the voiced/moderator clause never applies.
- `bot.channel` `general` joins the zone's local channels first when the bot is in none (as before); it has
  no alive check (3.3.5 `SendChatMessageToChannel`).
- Reader errors: `chat_authority` fails `peer_unavailable` when `peer` is not in world; `chat_context`
  fails `invalid_channel` for a channel other than `whisper|say` (an offline peer is `ready: false`).
- `bot.directed_chat` text is sanitized like every chat action (`|` escapes stripped, ≤ 500 bytes); a whisper
  the recipient no longer accepts at send time fails `not_ready`.
- `duel.event` is emitted when a human, an adapter cohort body (`cohort_guids`) or a chat cohort body takes
  part; PlayerbotV2's ambient bot-vs-bot duels are not reported.
- PlayerbotV2 ready-check chatter (the "low hp, eating first" style reason and the "ready" banter, the port of
  mod-playerbots' ReadyCheckAction report) is spoken by no bot, as 3.3.5 suppresses it for every bot; the native ready answer is.
- The command gate also skips enrolled bots in `RouteGroupOrder` (incl. the pull follow-release) and the
  on-my-way ping, and never picks one as the squad messenger (`DispatchSquadLine`, add-on pivot).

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

## F15 material trade (and its operator trial)

Forever only; 3.3.5 keeps `28_material_trade.lua` / `29_material_trade_trial.lua` (it never hands
`material_trade` to the sidecar). Sidecar `adapter/material-trade.ts` (`materialTrade`, the trial,
`materialTradeMeetingObserved` and `materialTradeHooks.handoffConfirmed` for F16) and
`adapter/item-demand.ts` (`publishItemDemand`, the `18_item_demand.lua` publisher); engine
`AiSoulMaterialTrade.{h,cpp}`, `AiSoulMaterialTradeCore.h`; patch `0011`.

Readers:

| kind | params | data |
|---|---|---|
| `material_trade` | `{peer, bag?, slot?, item_id?, stack_guid?, count?, price_copper?, supplier_reserve?, recipient_gold_reserve?}` | `{peer_online, peer_generation, peer_native_generation, same_map, same_instance, distance, near (≤ 5 yd), supplier_ready, recipient_ready}`; with the stack fields also `measured, reason, before?: {supplier_inventory, recipient_inventory, supplier_money, recipient_money}, snapshot` (`28_material_trade.lua` `measure()`) |
| `body_ready` | `{ungrouped?}` | `{ready}`: alive, out of combat, not moving, not in flight, not casting (`UNIT_STATE_CASTING`), ungrouped when asked (`AI_MMO.profession_body_ready`) |
| `item_holdings` | `{item_id}` | `{item_id, count (carried), count_with_bank, usable (CanUseItem(template) == OK), money}` |
| `stack_candidates` | `{item_id}` | `{item_id, total, quest_item, backpack: 255, bags: [{bag, size}], stacks: [{bag, slot, guid, count, tradeable, soul_bound, account_bound}]}`: backpack then the four bags in slot order (the 3.3.5 scan of bags 255, 19-22; Forever 255 and 30-33) |
| `craft_recipe` | `{spell_id}` | `{recipe: null \| {spell_id, skill_id, required_rank, output: {item_id, count}, reagents: [{item_id, count}]}}` (`ReadCraftRecipe`; a random count is the effect's scaling variance, Classic DB2 has no DieSides) |

`material_trade` snapshot: `material_trade|supplier=|recipient=|recipient_generation=|recipient_native=|bag=|slot=|stack=|item=|count=|price=|supplier_reserve=|recipient_gold_reserve=|si=|ri=|sg=|rg=`
(`material_trade|unmeasured|<reason>` when the pair cannot be measured).

| lease | params | admission | completion (the engine's) |
|---|---|---|---|
| `material_trade` (body: supplier) | the reader params + `{peer_generation, peer_native_generation, commitment_id, permit?: {operation_id, meeting_operation_id, meeting_event_id, meeting_spawn_id, expires_ms}}` | the fence is the dispatch-authorized `measure()`; fence expiry = the intent's `expires_ms`; recipient generation / native unchanged; holds `errand+motor` on both bodies (`soul_lease_held`); a `permit` is installed first (`InstallMaterialTradePermit`: `gate_disabled`, `actor_ineligible`, `meeting_permit_missing`, `permit_rejected`, `permit_duplicate`); then `AiMmoMaterialTrade::Execute` through `Playerbot::API::propose_trade / open_trade / set_trade_item / set_trade_gold / accept_trade` (one world-thread call, no tick between the exact-window check and both accepts). Not attempted → `native_denied not_attempted` | phase `pending` until the trade commit witness resolves: `completed trade_committed` / `failed persistence_failed` / `failed persistence_unconfirmed` (no witnessed accept) with receipt `{material_trade: {attempted, persistence, supplier_inventory: {before, after}, recipient_inventory, supplier_money, recipient_money}}` (`ReadMaterialTrade` verbatim); recipient gone / relogged → `failed actor_changed`, intent expiry → `failed expired`, both with `{}` |
| `stack_prepare` (body: supplier) | `{bag, slot, guid, item_id, count, reserve, trial, recipient?, meeting_spawn_id?}` | the scanned source is still that stack; `AiMmoMaterialTrade::PrepareStack` (env gates, or the F16 meeting permits when `recipient` is given) else `native_denied stack_preparation_unconfirmed` | immediate `completed stack_prepared` `{bag, slot, guid, count, item_id}` |

The sidecar maps every terminal exactly as `28_material_trade.lua` `poll()` did: no admitted lease,
a synthetic / revoked / expired terminal, no `material_trade` result, `attempted != true`, or an
actor no longer current → `native_indeterminate`; `persistence != committed` → `save_unconfirmed`;
then the four balance pairs must equal the authorized `measure()` and move by exactly `count` /
`price_copper` (`snapshot_unreconciled`) before the `material_trade_result` evidence and `settle`.

Patch `0011` (`0011-playerbot-v2-soul-trade-commit-witness.patch`): TrinityCore
`TradeCommitWitness.h` + `TradeData::ObserveCommit()` (only before either side accepted) and
`HandleAcceptTradeOpcode` committing a witnessed trade's save with `AsyncCommitTransaction`,
completing the witness from the transaction callback (an abandoned callback stays pending, as
`azerothcore-trade-completion.patch`); PlayerbotV2 `API::propose_trade / open_trade /
set_trade_item / set_trade_gold / accept_trade` (the normal trade opcode handlers).

- Native gates (worldserver env, as on 3.3.5): `LIVING_WORLD_NATIVE_EVIDENCE_ENABLED`,
  `LIVING_WORLD_MATERIAL_TRADE_TRIAL_ID`, `_SUPPLIER_GUID`, `_RECIPIENT_GUID`, `_ITEM_ID`,
  `AI_MMO_DYNAMIC_MEETINGS_ENABLED`. The permit claim is `<LogsDir>/ai-mmo-trade-permit-<op>.once`.
- `LIVING_WORLD_MATERIAL_TRADE_CHARACTERS_SCHEMA` stays explicit on 3.3.5; with
  `AI_MMO_CORE_DIALECT=forever` an empty value derives it from the dialect (`AI_MMO_CHARACTERS_DB`,
  `characters`). The Forever compose sets it empty so the shared `.env` value never applies.
- The trial's one-shot markers (`ai-mmo-material-preparation-<trial>`, `ai-mmo-material-<trial>`)
  are `mkdir -m 700` directories in the sidecar's persistent volume
  (`AI_MMO_SIDECAR_ONCE_DIR`, default `/runtime-data/ai-mmo-once`), since the trial runs there.
- F16 installs `AiSoul::MaterialTrade::SetMeetingPermitCheck` (the 3.3.5 `MeetingPermitRegistry().Allows`);
  until then dynamic permits and dynamic stack preparation are refused.

## Interrupts and zone assist

Forever only, and off by default on both realms; 3.3.5 keeps `soul_interrupts.lua` and
`bot_zone_assist.lua` (both disabled in `00_bootstrap.lua`) and never hands `interrupts` or
`zone_assist` to the sidecar. Sidecar `controllers/interrupts.ts` (`AI_MMO_LEGACY_INTERRUPTS=1`)
and `controllers/zone-assist.ts` (`AI_MMO_LEGACY_PLAYERBOT_ZONE_ASSIST=1`); engine
`AiSoulInterrupts.{h,cpp}`, `AiSoulZoneAssist.{h,cpp}`. No patch.

| piece | semantics |
|---|---|
| action `interrupts.config {give_xp}` | sent on every Forever `adapter.hello`; `player.give_xp` is emitted only while `give_xp` is true |
| event `player.give_xp {player, amount, hp_pct, mana_pct}` | `PlayerScript::OnGiveXP` (ALE `PLAYER_EVENT_ON_GIVE_XP`, 12), every player |
| `player.level`, `player.killed_by_creature` + `hp_pct, mana_pct` | the body's `GetHealthPct()` / `GetPowerPct(POWER_MANA)` at the hook (ALE reads them live) |
| `world.snapshot` humans + `hp_pct, mana_pct, combat_reach`; bots + `combat_reach` | the 30 s low HP / mana poll over every player, and `WorldObject::GetDistance` (exact distance less both combat reaches) |
| action `bot.teleport {bot, near, dx, dy}` | \|dx\|, \|dy\| ≤ 15; `bot` a bot session, `near` a human, both in world; `TeleportTo(near.map, near.x + dx, near.y + dy, near.z, 0)` at execution. Errors `target_unavailable`, `ineligible`, `invalid_offset`, `soul_lease_held` (`SoulHeldByOther`: a lease holds the body's PlayerbotV2 soul slot; the standing fence is not a hold), `teleport_failed` |
