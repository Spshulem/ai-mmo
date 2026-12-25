# Unified Soul Adapter (protocol v1)

One sidecar, two game cores. The sidecar owns every soul decision; each core runs a
thin adapter that reports what happened and carries out a fixed vocabulary of
actions.

| Core | Adapter | Lives in |
|---|---|---|
| AzerothCore 3.3.5a + mod-playerbots | Eluna/ALE Lua | `lua/scripts/00_bootstrap.lua`, `lua/scripts/01_soul_adapter.lua` |
| WoW Forever (TrinityCore Classic 1.60) + PlayerbotV2 | C++ `AiSoulBridge` | `runtime/forever/modules/AiSoulBridge/AiSoulAdapter.*` |
| both | sidecar adapter | `sidecar/src/adapter/` |

## Rule

Decisions live in the sidecar; reflexes stay in the engine. "Reflex" means anything that
must react within one world tick or needs live engine state the sidecar cannot see:
combat, movement completion checks, group-completion polling, the say-suppression gate
for a bot's own line, and deduping our own re-emitted chat.

## Transport

All calls are `POST`, bearer-authenticated like the other internal routes.

- `/adapter/v1/events` `{ core, events: Event[] }` (max 32 events) returns
  `{ accepted, actions: Action[] }`. Actions that can be decided without a model call
  come back immediately; model-backed work runs in the background and is queued.
- `/adapter/v1/poll` `{ core, max? }` returns `{ actions: Action[] }`. Adapters poll
  every 500 ms.

The action queue is in memory, per core. Each action has an `id`, an `expires_at`, an
optional `delay_ms` (the engine schedules it), and an optional `ack: true`. When an
acked action finishes, the engine reports an `action.result` event with
`{ action_id, ok, error?, data? }`. A sidecar restart drops queued actions; that is
acceptable because every behavior is periodic or player-triggered.

## References

- `player`: `{ guid, name, level, race, class, map, zone, x, y, z, o, is_bot }`. `guid`
  is the character's low guid.
- `creature`: `{ guid, entry, name, map, x, y, z }`. `guid` is the DB spawn id, so it
  survives respawns on both cores.
- A unit target in an action is `{ type: "player" | "creature", guid }`.

The sidecar sends `adapter.config` with the set of soul creature spawn ids, so neither
adapter guesses which creatures are souls.

## Events (engine → sidecar)

| kind | payload |
|---|---|
| `adapter.hello` | `{ adapter_version, features[] }`. Sent at startup; returns `adapter.config` |
| `player.login` / `player.logout` | `{ player }` |
| `player.level` | `{ player, old_level }` (Forever adds the body's `hp_pct, mana_pct`) |
| `player.kill_creature` | `{ player, creature, rank }` |
| `player.killed_by_creature` | `{ player, creature }` (Forever adds the body's `hp_pct, mana_pct`) |
| `player.killed_by_player` | `{ player, killer }` |
| `player.quest_complete` / `player.quest_accept` | `{ player, quest_id }` |
| `player.first_login` | `{ player }` |
| `player.enter_combat` | `{ player, enemy? }` (3.3.5 only; TrinityCore has no hook) |
| `player.group_invite` | `{ player, member_name }` (3.3.5 only) |
| `player.chat` | `{ player, channel: say\|whisper\|party, text, target?, group_context?, members? }`. A whisper to a bot carries the engine's observed party state; party chat carries member guids |
| `player.command` | `{ player, text }`. `.shop ...` / `.econ ...`, already swallowed by the engine |
| `bot.chat_out` | `{ bot, channel: "say", text }`. A mapped bot was about to speak; the engine suppressed it and waits for a `bot.say` |
| `group.outcome` | `{ bot, correlation_id, outcome, completion, command, member_count, in_lfg, in_dungeon }` |
| `world.snapshot` | `{ humans: player[], bots: bot[], creatures: creature[] }`, every 5 s. Bots carry `hp_pct, mana_pct, in_combat, in_group, in_lfg, in_instance, moving, role`. Creatures are the soul creatures within 50 yd of a human, with `home_x/y/z`. Forever humans also carry `hp_pct, mana_pct`, and humans and bots `combat_reach` |
| `player.give_xp` | `{ player, amount, hp_pct, mana_pct }` (Forever, only after `interrupts.config {give_xp: true}`): ALE `PLAYER_EVENT_ON_GIVE_XP` (12) / `PlayerScript::OnGiveXP` |
| `action.result` | `{ action_id, ok, error?, data? }` |

## Actions (sidecar → engine)

| kind | payload | 3.3.5 (Lua) | Forever (C++) |
|---|---|---|---|
| `adapter.config` | `{ soul_creature_guids[], poll_ms, snapshot_ms }` | registry | registry |
| `unit.say` | `{ unit, text }` | `SendUnitSay` / `Say` | `Say` |
| `unit.emote` | `{ unit, emote_id }` | `HandleEmoteCommand` | `HandleEmoteCommand` |
| `unit.stand` | `{ unit, state: stand\|sit\|kneel }` | `SetStandState` | `SetStandState` |
| `unit.move` | `{ unit, mode: follow\|point\|home\|idle\|random, target?, dist?, angle?, x?, y?, z?, radius? }` | `Move*` | `MotionMaster` |
| `unit.wander` | `{ unit, radius }` (0 = stop wandering) | `SetWanderRadius` | `SetWanderDistance` |
| `bot.whisper` | `{ bot, to, text }` | `SendWhisperToPlayer` | non-reentrant whisper packet |
| `bot.say` | `{ bot, text }` | `Say` (marked synthetic) | `Playerbot::API::say` |
| `bot.party` | `{ bot, text }` | party chat to each member | party chat |
| `bot.channel` | `{ bot, channel: general\|lfg, text, delivery_id }`, acked | `SendChatMessageToChannel` | `Channel::Say` |
| `bot.group` | `{ bot, sender, chat_command, completion, acknowledgement, correlation_id, timeout_ms, fanout_limit, follow_after_group }` | `playerbot_group.dispatch` (whisper command, fan-out, poll) | `Bridge::DispatchGroupAction` (PlayerbotV2 API, poll) |
| `bot.strategy` | `{ bot, acore_commands[]?, stance_order? }` | self-whisper `nc`/`co` | close the owner-order window for `passive` |
| `player.message` | `{ player, text }` | `SendBroadcastMessage` | `ChatHandler::SendSysMessage` |
| `player.money` | `{ player, delta_copper }`, acked; debits fail with `insufficient_funds` + `data.coinage` | `ModifyMoney` | `ModifyMoney` |
| `player.mail` | `{ player, subject, body, copper }`, acked | `SendMail` | `MailDraft` |
| `player.teleport` | `{ player, map, x, y, z, o }` | `Teleport` | `TeleportTo` |
| `world.spawn_object` | `{ near_player, entry, map, x, y, z, o }`, acked with `data.guid` | `PerformIngameSpawn` | `GameObject::CreateGameObject` |
| `world.despawn_object` | `{ near_player, guid }` | `RemoveFromWorld` | `GameObject::Delete` |
| `interrupts.config` | `{ give_xp }` | — | `player.give_xp` on/off (default off) |
| `bot.teleport` | `{ bot, near, dx, dy }`, \|dx\|, \|dy\| ≤ 15 | — (`bot_zone_assist.lua` calls `Teleport` itself) | `TeleportTo(near's map, x + dx, y + dy, z, 0)`; `bot` a bot session, `near` a human; `soul_lease_held` when another holder owns the body's soul lease |

`bot.group` names a command from the closed allowlist of whichever core sent the
whisper (mod-playerbots `invite`/`lfg 5`/`follow`/`leave`; PlayerbotV2 adds
`accept`, `lfg_fill`, `setrole ...`). The engine dispatches it, polls for completion,
and reports a `group.outcome` event.

On Forever the sidecar writes the `playerbot_v2_personality` row itself; only the
stance reaches the engine.

Every text field is sanitized again by the engine for its client.

## Feature map

| Feature | Old home | New sidecar controller | Triggered by |
|---|---|---|---|
| presence | `world_presence.lua`, C++ | `presence` | `player.login/logout` |
| world events | `world_events.lua` | `world-events` | `player.kill_creature`, `player.level` |
| observe | `soul_observe.lua`, C++ | `observe` | kill, death, level, quest |
| NPC talk + actions | `npc_chat.lua` | `npc-chat` | `player.chat` say near a soul creature |
| trade | `soul_trade.lua` | `npc-chat` (parser in sidecar) | `player.chat` say |
| ambient chatter | `soul_chatter.lua` | `chatter` | snapshot |
| decisions | `soul_decide.lua` | `decide` | snapshot |
| job emotes | `soul_jobs.lua` | `jobs` | snapshot |
| bot chat | `playerbot_bridge.lua`, C++ | `bot-chat` | `player.chat`, `bot.chat_out` |
| group control | `playerbot_group.lua`, C++ | `bot-chat` + `group-outcome` | whisper, `group.outcome` |
| social whispers | `bot_social.lua` | `social` | snapshot |
| public chat | `bot_alive_chat.lua`, C++ | `public-chat` | snapshot, `player.level` |
| population | `living_population.lua`, C++ | `population` | snapshot |
| programs | `playerbot_program.lua`, C++ | `program` | login, level, death, snapshot |
| economy | `economy.lua` | `economy` | `player.command`, login, snapshot |
| interrupts | `soul_interrupts.lua` | `interrupts` | snapshot (30 s), `player.killed_by_creature`, `player.level`, `player.give_xp` |
| zone assist | `bot_zone_assist.lua` | `zone_assist` (action `bot.teleport`) | snapshot (30 s after start, then 3 min) |
| RTS | `rts_*.lua` | unchanged (3.3.5 only) | |

## This realm (3.3.5)

`runtime/unified-adapter.override.yml` hands the adapter presence, world events, NPC
talk and trade, chatter, decisions, job emotes, and the economy. The realm's own
scripts keep bot chat and party control (soul authority, `playerbot_bridge.lua`,
`06_playerbot_coordination.lua`, `playerbot_group.lua`), programs
(`playerbot_program.lua`), observation (`soul_observe.lua`, which now needs native
witnesses), public chat, social whispers, and population. The scripts the adapter
replaced (`world_presence`, `world_events`, `npc_chat`, `soul_trade`, `soul_chatter`,
`soul_decide`, `soul_jobs`, `economy`) are removed.

## Configuration

Each events request may carry `features`: the features that core hands to the
sidecar. Controllers for other features stay idle, so a realm whose own scripts still
own something (3.3.5's soul-authority chat and party control, for example) can move
over one feature at a time. The Lua adapter reads `AI_MMO_ADAPTER_FEATURES` (comma
separated; empty = all) and only registers the matching hooks. The C++ adapter sends no
list, which means all features.

The adapter is the only soul path on both cores. The sidecar reads the feature
switches (`AI_MMO_PLAYERBOT_PUBLIC_CHAT`, `AI_MMO_PLAYERBOT_OVERNIGHT_CHAT`,
`AI_MMO_PLAYERBOT_DINGS`, `ECONOMY_ENABLED`); both compose files pass them through.

Reflexes that stay in the engines:
- Holding back a mapped bot's own /say on 3.3.5 (a human within 35 yd, 8 s per bot,
  half the time) so the sidecar can rewrite it.
- The soul-bot lookup that suppresses PlayerbotV2's canned chat on Forever.
- Party command dispatch, fan-out, and completion polling.

Behavior changes from the legacy code:
- Only soul-mapped bots answer whispers with the model (3.3.5 random bots used to).
- A trade message no longer also gets a talk reply.
- Observations ignore bots; world events still count them.
- Economy whisper commands are gone (they never fired: `economy.lua` hooked event 33,
  which is enter-combat); `.shop`/`.econ` work, and yield mail now uses `SendMail`'s
  documented argument order.
- Soul creature jobs only run for souls a human can see.

Interrupts and zone assist (`controllers/interrupts.ts`, `controllers/zone-assist.ts`;
engine `AiSoulInterrupts.*`, `AiSoulZoneAssist.*`): both scripts are switched off on the
3.3.5 realm (`AI_MMO.ENABLE_LEGACY_INTERRUPTS` / `ENABLE_LEGACY_PLAYERBOT_ZONE_ASSIST` are
`false` in `00_bootstrap.lua`), so Forever keeps them off unless the sidecar has
`AI_MMO_LEGACY_INTERRUPTS=1` / `AI_MMO_LEGACY_PLAYERBOT_ZONE_ASSIST=1`. When on they do
what the scripts would: check-in bodies, the per-character 30 s cooldown and the 30 s
poll exactly as `soul_interrupts.lua` (its whisper hook is on ALE event 33, enter combat,
and never fires; event 12 is XP gain, reported as `quest_done "quest #<xp>"`); the zone
assist pull exactly as `bot_zone_assist.lua`, with Lua timers anchored at the engine's
`adapter.hello` boot. Forever adds one rule: `bot.teleport` never moves a body whose
PlayerbotV2 soul lease another holder owns (the pull still counts it, as the Lua's
`pcall` counts a failed teleport).


## Tests

- Sidecar: `bun test` in `sidecar/` (controllers in `src/adapter/*.test.ts`).
- Lua: `lua lua/tests/soul_adapter_test.lua` and
  `lua lua/tests/soul_adapter_features_test.lua` from the repo root run the scripts
  against a fake ALE.
- C++: syntax-checked against the pinned Forever TrinityCore tree with PlayerbotV2.

## NPC soul bodies

Stationary souls need a creature in the world. `sidecar/scripts/materialize-npc-souls.ts`
clones a stock villager template per soul and spawns it beside known Goldshire NPC
positions (both cores); `sidecar/scripts/copy-npc-souls.ts` copies a zone's townsfolk
between ai_mmo databases. Restart the world server afterwards.
