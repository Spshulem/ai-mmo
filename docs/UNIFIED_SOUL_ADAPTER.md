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
| `player.level` | `{ player, old_level }` |
| `player.kill_creature` | `{ player, creature, rank }` |
| `player.killed_by_creature` | `{ player, creature }` |
| `player.killed_by_player` | `{ player, killer }` |
| `player.quest_complete` / `player.quest_accept` | `{ player, quest_id }` |
| `player.chat` | `{ player, channel: say\|whisper\|party, text, target? }` (`target` is the whisper receiver) |
| `bot.chat_out` | `{ bot, channel: "say", text }`. A mapped bot was about to speak; the engine suppressed it and waits for a `bot.say` |
| `group.outcome` | `{ bot, correlation_id, outcome, completion, command, member_count, in_lfg, in_dungeon }` |
| `world.snapshot` | `{ humans: player[], bots: bot[], creatures: creature[] }`, every 5 s. Bots carry `hp_pct, mana_pct, in_combat, in_group, in_lfg, in_instance, moving, role`. Creatures are the soul creatures within 50 yd of a human, with `home_x/y/z` |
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
| `bot.group` | `{ bot, sender, op, role?, correlation_id, completion, timeout_ms, follow_after_group }` | whisper command + poll | `Playerbot::API` + poll |
| `bot.strategy` | `{ bot, acore_commands[]?, forever_personality?, stance_order? }` | self-whisper `nc`/`co` | personality upsert |
| `player.message` | `{ player, text }` | `SendBroadcastMessage` | `ChatHandler::SendSysMessage` |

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
| group control | `playerbot_group.lua`, C++ | `bot-chat` + `bot.group` | whisper |
| social whispers | `bot_social.lua` | `social` | snapshot |
| public chat | `bot_alive_chat.lua`, C++ | `public-chat` | snapshot, `player.level` |
| population | `living_population.lua`, C++ | `population` | snapshot |
| programs | `playerbot_program.lua`, C++ | `program` | login, level, death, snapshot |
| economy | `economy.lua` | phase 4 | `.shop` command |
| RTS | `rts_*.lua` | unchanged (3.3.5 only) | |

## Rollout

`AI_MMO_ADAPTER_V1=1` (Lua env) or `AiSoulBridge.AdapterV1 = 1` (C++) switches a core
to the adapter. The legacy scripts and C++ handlers return early when it is on. Once both
cores are verified in game, the legacy code is deleted.

Phases:
1. Protocol, queue, routes, both adapters' runtime and executor; presence, world events,
   observe.
2. Creature souls: NPC talk, trade, chatter, decide, jobs.
3. Playerbots: bot chat, group, social, public chat, population, programs.
4. Economy.
5. Delete the legacy scripts and handlers.

Known content gap: WoW Forever has no soul creatures yet (all 3,028 Forever souls are
Playerbots), so phase 2 features run on 3.3.5 only until souls are spawned in the
Forever world.
