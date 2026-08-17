# Souls on Playerbots — Integration Plan

**Status:** In progress — 2026-06-23
**Owner:** Project contributors
**Supersedes the Phase-2 "adventurer cohort" approach in** [`2026-05-07-ten-thousand-souls-design.md`](./2026-05-07-ten-thousand-souls-design.md)

**Implementation status (branch `souls-on-playerbots`):**
- ✅ **Phase 1** — memory-aware bot chat (shared `buildConversation`, `/playerbot/chat`
  memory path, bridge `player_guid` threading, COALESCE gossip fix). Verified via
  `bun build` (full graph resolves/transpiles).
- ✅ **Phase 2** — persona-driven materialization already existed; added explicit
  `persona.class` hint; documented why level/zone aren't seeded (RandomBot-managed).
- ✅ **Phase 3** — behavior-program DSL + `/soul/program` compiler + `017_soul_program.sql`
  + translator scaffold. Code complete; runtime control-surface is the spike (§7 step 7).
- 📋 **Phase 0** — consolidation staged as a runbook + helper script (needs your machine:
  Docker build + in-game). See `docs/playerbots-consolidation-runbook.md`.
- 📋 **Phase 4** — decommission audit complete (below); removals happen post-consolidation.

Outstanding before this is live: run Phase 0 (base swap + build), then in-game verify
Phase 1 (bot remembers you) and spike the mod-playerbots control surface for Phase 3.

## 1. Decision

Stop hand-rolling adventurer behavior in Eluna/Lua. Use **mod-playerbots** as the
behavioral foundation (the "body") and keep the **soul system** as the identity and
memory layer (the "mind"). We were always going to need real movement, combat,
questing, leveling, grouping, AH usage, and pathing for the ~30–40% adventurer
cohort — mod-playerbots already does all of that, battle-tested. Rebuilding it in Lua
would be enormous and fragile.

**Division of labor:**

| Layer | Owner | Status |
|---|---|---|
| **Body** — move, fight, quest, level, group, AH, pathing, class rotations | mod-playerbots | ✅ running (30–50 bots in `ai-mmo-pb`) |
| **Mind** — persona, memory, insight, history, goals, social graph, LLM chat | our soul system + sidecar | ✅ built (for stationary souls) |
| **Bridge** — chat interception, memory wiring, goal→behavior | `playerbot_bridge.lua` + `/playerbot/*` | ⚠️ draft; **memory not wired** |

### Control model — an LLM mind on a deterministic body

The fear of "losing control to the playerbots black box" rests on a false binary (LLM
drives every action *or* we surrender everything to the engine). We use the LLM at **two
surfaces** and leave **execution** deterministic. The LLM is a **compiler, not a runtime
interpreter** — it writes the playbook occasionally; the engine runs it cheaply forever.

| Tier | Who decides | Cadence | Runtime cost | Example |
|---|---|---|---|---|
| **0 — Compiled policy** | LLM (offline) → engine | recompiled daily / on trigger | ~free at runtime | "grind Westfall, sell loot, save for a mount" |
| **1 — Reactive rules** | deterministic triggers; *thresholds set by the LLM* | every tick | free | attacked + low bravery → flee; high → fight |
| **2 — Live LLM moments** | LLM (interpreter) | rare, on demand | $ | chat, whispers, negotiation, a novel situation |

So: **open-ended where it matters** (decisions, reactions, conversation), **deterministic
where it's just mechanics** (movement, combat, rotations). The bot *feels* alive and
unpredictable because its goals, reactions, and dialogue come from a mind — even though
~99% of runtime is cheap deterministic execution. mod-playerbots becomes an executor we
**configure**, not a brain we surrender to; the behavior program is *our* artifact —
inspectable, overridable, bounded by a vocabulary we define.

**Leash setting: loose (decided).** The program sets *what* (goal, zone, dispositions,
which strategies are ON) and lets playerbots' own AI improvise the *how*. We do not script
every waypoint — the surprise is the point. Tight, fully-scripted programs are reserved for
deliberate story beats (a soul's `arc` reaching a planned moment). Tier 0 + the DSL that
makes this real are built in **Phase 3**.

## 2. Current state (what already exists)

**Already done toward this pivot:**
- mod-playerbots + Eluna (`mod-ale`) merged into a **unified stack** in the
  `ai-mmo-pb` worktree, running 30–50 random bots side-by-side with our soul
  creatures. (`903ee6f`, `playerbots-install-resume.md`)
- `soul_playerbot` mapping table (`soul_id` ↔ `character_guid`) — `011_soul_playerbot.sql`
- `is_adventurer` flag (~33% of non-stationary souls, deterministic) — same migration
- `materialize-adventurers.ts` — turns an adventurer soul into a real
  `acore_characters` row — `b1e8765`, `7d1d23f`
- `playerbot_bridge.lua` — intercepts bot `/say`, whisper, and party chat, routes to
  `/playerbot/chat` — `cc91880`, `a02d7a3`, `31aa2d3`
- `/playerbot/lookup` + `/playerbot/chat` sidecar routes — `cc91880`

**The full memory/history system (built for stationary souls via `/npc/talk`):**
- `memory` table — append-only per-(player, soul) log; speaker ∈
  `player|soul|overheard|observed`; `importance` score; `embedding` column
- `insight` table — LLM-distilled "what this soul knows about you" + `trust_level`
- Reflection: 10-min cron **and** fire-and-forget per-conversation — `625f9e6`, `0e607cf`
- Embeddings recall (recent-6 chronological + top-4 cosine-similar) — `335b744`, `009_memory_embeddings.sql`
- Player observation (souls notice your kills/levels/deaths) — `cb8eaa8`
- Gossip propagation (nearby related souls record `overheard` rows) — `352aeb5`, `473c2ba`
- World-event gossip surfaced into chat — `0e607cf`

## 3. The core gap

`/playerbot/chat` (`sidecar/src/routes/playerbot.ts`) **only loads `persona_json`.**
It does not load insight, does not load memory, does not write memory, and does not
trigger reflection. Compare to `/npc/talk` (`npc-talk.ts`), which does all of it.

**Result today:** playerbot adventurers have *personality but no memory.* They won't
remember a player, reference past interactions, react to what they witnessed, or gossip.
The entire history system is sitting unused on the adventurer path.

A secondary gap: the bridge doesn't pass `player_guid` to `/playerbot/chat`, so there's
no key to attach memory to. The whisper/say hooks know the player (`sender`) but don't
forward their guid.

Closing this gap is the highest-leverage work and is mostly plumbing.

## 4. Phase 0 — Repo consolidation (merge playerbots INTO ai-mmo)

**Goal:** one repo, one stack. Today `ai-mmo` uses **vanilla** AzerothCore
(`azerothcore/azerothcore-wotlk@master`) with a non-building `mod-playerbots` dropped in;
the working stack lives in `ai-mmo-pb` on the **Playerbot fork**
(`mod-playerbots/azerothcore-wotlk@Playerbot`). The merge is really an **AC base swap**,
not a module copy.

Steps:
1. **Repoint `ai-mmo/azerothcore` to the Playerbot fork.** It's a vendored nested clone
   (no submodule). Re-origin to `mod-playerbots/azerothcore-wotlk`, branch `Playerbot`,
   pin to the commit `ai-mmo-pb` runs (`3258e4c`). *Back up the current vanilla clone
   first; don't discard.*
2. **Rename `mod-eluna` → `mod-ale`.** The Playerbot fork's `modules/CMakeLists.txt`
   greps the folder name `mod-ale` to wire Lua headers (`ConfigureALEModule()`); with
   `mod-eluna` the LuaEngine can't find `lua.h`. (Documented gotcha.)
3. **Bring over `mod-ah-bot`** and the tuned `playerbots.conf`
   (`MinRandomBots=30`, `MaxRandomBots=50`, `RandomBotAutologin=1`) from `ai-mmo-pb`.
4. **Reconcile docker-compose.** Adopt the `ai-mmo-pb` ports/services
   (`ac-pb-*`, 3307/3725/8086) or rename to one canonical set. One stack only — the two
   share AC schema names and must not run simultaneously.
5. **Apply all SQL in order:** AC base/updates → mod-playerbots
   (`world`/`characters`/`playerbots` DBs) → our `sql/ai_mmo/*.sql` (001→016).
   Keep `AC_PLAYERBOTS_UPDATES_ENABLE_DATABASES=0` (we apply playerbots SQL manually).
6. **Verify:** worldserver boots, bots auto-login, our soul creatures still spawn, sidecar
   reaches the DB, `/npc/talk` still works against a stationary soul.
7. **Re-validate RTS + economy on the fork.** ⚠️ **This is the sharpest risk and was
   nearly missed.** All the recent RTS/economy work (`rts_*.lua`, `economy.lua`,
   `sql/ai_mmo/013–016`, the June commits) was built and run on the **vanilla** stack and
   has **never run on the Playerbot fork.** The fork diverges from vanilla core; Eluna API
   behavior, hooks, and SQL assumptions must be re-tested. Boot the fork and smoke-test:
   start an RTS match, spawn units, run an economy `.shop` command, before declaring parity.
8. **Retire `ai-mmo-pb`** once parity is confirmed (keep the branch as a tag/backup).

**Acceptance:** a single `ai-mmo` checkout builds the Playerbot-fork worldserver with
`mod-ale` + `mod-playerbots` + `mod-ah-bot`, runs bots, serves `/npc/talk` and
`/playerbot/chat` from one sidecar, **and** RTS + economy still work.

> **Note on confirmed facts:** mod-playerbots' README explicitly states vanilla AC "will
> not work" — the base swap is mandatory, not optional. Both stacks already run the
> identical module commit (`da3237f`); only the AC core differs. The valuable code
> (`lua/`, `sidecar/`, `sql/`, our modules) lives in the main repo, *outside* `azerothcore/`,
> so the swap doesn't touch it — but it does change the runtime it executes against.

## 5. Phase 1 — Memory-aware bot chat (the gap)

Make `/playerbot/chat` behave like `/npc/talk` for mapped souls. Port the pipeline:

1. **Thread `player_guid` through the bridge.** `playerbot_bridge.lua` already knows the
   initiating player on whisper (`sender`) and proximity on `/say`; forward
   `player_guid` (and `player_name`) in the `/playerbot/chat` body.
2. **In `/playerbot/chat`, when `soul_id` resolves:** reuse the `/npc/talk` logic —
   load `insight`, load memory (recent-6 + embedding top-4), load recent `world_event`s,
   build the persona+insight+overheard+observed+conversation prompt, structured LLM call,
   then append `player`/`soul` memory rows + eavesdrop pass + fire-and-forget reflection.
   - **Refactor first:** extract the shared *conversation-building* (steps 1–6 of
     `npc-talk.ts`: resolve → load insight/memory/events → build prompt → LLM →
     write-back) into a `buildConversation(...)` helper both routes call.
   - **But don't share blindly — the action layer differs.** `/npc/talk`'s structured
     output includes creature actions (`follow`/`sit`/`kneel`/`go_home`…) executed via
     Eluna creature movement. A playerbot is a *character*, not a creature, and is driven by
     mod-playerbots — those actions don't map 1:1. Share the conversation/memory; keep
     action-execution per-route (bots get a bot-appropriate action set, or none in P1).
3. **⚠️ Memory keys cleanly only for *directed* chat.** Memory is `(player_guid, soul_id)`.
   That's unambiguous for **whispers** and **player-initiated `/say` near one bot**. It is
   **ambiguous for ambient broadcast** (a bot's own `/say`/`yell`/`general`/`lfg`/`trade`
   with no specific addressee, possibly many players in range) — there's no single
   `player_guid` to attribute it to. **Scope P1 memory to directed interactions**
   (whisper + near-bot say). Ambient broadcast chat stays memoryless persona-only (as it is
   today), or later routes through the soul-to-soul conversation model (`335b744`), not the
   player memory table.
4. **Channel awareness stays.** `/playerbot/chat` already adapts tone per channel — keep
   that; memory just enriches the directed channels.
5. **Random-bot fallback unchanged.** Bots with no soul mapping keep the thin
   race/class/level persona and skip memory (no `soul_id`, nothing to remember against).
6. **Observation for bots.** Extend the existing player-observation channel so a bot-soul
   can also record `observed` rows about players it fought near / grouped with — later, not
   blocking.
7. **⚠️ Gossip needs a parallel path for bots.** The eavesdrop pass in `npc-talk.ts` joins
   `acore_world.creature` on `creature_guid` and compares *creature* positions to find
   nearby related souls. An adventurer soul running as a playerbot is an
   `acore_characters` row with **no creature at its position** — so overheard/gossip
   propagation does **not** reach or originate from bots as written. **Memory + insight
   transfer fine** (keyed on `soul_id`); only gossip breaks. Fix: add a character-position
   eavesdrop query (join on the bot's live position / `acore_characters`) for bot-souls, or
   defer gossip-for-bots to a later pass. Don't silently inherit the creature-only query and
   assume it works.

**Acceptance:** whisper a mapped adventurer bot twice across a session — the second reply
references the first. Tell it something, have a *related* nearby soul, then talk to that
soul — it knows (gossip already works in `/npc/talk`; this proves the bridge inherits it).

## 6. Phase 2 — Persona-driven identity & materialization

Make the *body* match the *mind* at creation time.

1. **Persona → class/race.** `materialize-adventurers.ts` should pick class/race from
   `persona_json` (a "blacksmith's apprentice turned adventurer" → human warrior; a
   "scrappy errand runner" → rogue) instead of arbitrary assignment.
2. **Persona → name.** Bot character name = soul name, so the name over the bot's head
   matches who they are.
3. **Persona → starting level/zone.** Seed level and spawn near the soul's `spawn_zone`
   so adventurers appear where their story is rooted.
4. **Backfill the mapping** for any already-materialized bots so `soul_playerbot` is
   complete and `/playerbot/lookup` always resolves.

## 7. Phase 3 — The soul mind: LLM-as-compiler + behavior-program DSL

The real R&D, and the resolution to the "control vs. determinism" tension. A soul's
persona + goal must steer its playerbot behavior **open-endedly, without an LLM in the
runtime loop.** The LLM is a **compiler**: periodically (or on a trigger) it reads
`persona + primary_goal + current state` and emits a validated **behavior program**; a
deterministic translator applies that program via mod-playerbots strategies; the engine
executes it cheaply. See *Control model* in §1 for the tiered framing. **Loose leash by
default** — the program sets goals, dispositions, and which strategies are ON, then lets
playerbots' own AI improvise the details.

1. **Behavior-program DSL.** Define a validated `SoulBehaviorProgram` schema. The LLM emits
   **data, never code** — an allowlisted vocabulary (objective kinds, zone names,
   mod-playerbots strategy names, reaction names, disposition keys), validated exactly like
   `/npc/dm` actions already are. Shape:
   ```jsonc
   {
     objective:    { kind: "save_gold", target: 500, deadline_days: 7 },
     zone_plan:    ["Westfall", "Duskwood"],
     pb_strategies:{ enable: ["grind","quest","loot","ah"], disable: ["pvp"] },
     dispositions: { aggression: 0.2, bravery: 0.7, greed: 0.4, sociability: 0.8 },
     reactions:    { on_attacked: "flee_if_low_hp", on_greeted: "wave_back" },
     recompile_when: ["goal_met","died_3x","leveled_5","world_event:war"]
   }
   ```
2. **The compiler.** Repoint the existing daily-intent tick (`/soul/decide`, `soul-decide.ts`,
   `012_soul_goal.sql`) to emit a `SoulBehaviorProgram` (structured output) instead of an
   Eluna movement script. Fires per server-day per active adventurer, or on a recompile
   trigger — cheap because rare. Pause-when-empty still applies.
3. **Recompile triggers (deterministic).** `goal_met`, `died_3x`, `leveled_5`,
   `world_event:*`, `entered_new_zone`. Between triggers the program is **fixed** → behavior
   is deterministic, reproducible, and debuggable. The LLM does not run per tick.
4. **The translator (deterministic, no LLM).** Sidecar/Lua reads the program and (a) issues
   mod-playerbots strategy enable/disable + target commands, (b) installs the Tier-1
   reaction rules with the LLM-set disposition thresholds.
5. **Tier-1 reactions.** A small deterministic trigger→action set (`on_attacked`,
   `on_greeted`, `on_player_nearby`, …) whose *parameters* (flee HP threshold, aggression)
   come from the program's `dispositions`. Identical code, persona-specific behavior — a
   timid soul and a brave one run the same reaction with different weights.
6. **Loose leash.** Programs specify *what* (goal, zone, dispositions, strategies on), not
   *how* (every waypoint). playerbots improvises execution. Reserve tight, fully-scripted
   programs only for deliberate story beats (a soul's `arc` reaching a planned moment).
7. **Spike first — the one real unknown.** mod-playerbots' programmatic control surface:
   which strategies/commands can we safely drive from outside, and what can the DSL target?
   Time-box a spike *before* building the DSL, so the vocabulary matches what the engine
   actually exposes.

**Acceptance:** two adventurers with opposite personas (timid scholar vs. reckless
mercenary), identical starting conditions, **visibly diverge** in where they go, what they
pursue, and how they react to being attacked — with the LLM firing only at recompile, never
per tick.

## 8. Phase 4 — Decommission audit (don't delete blindly)

Audited each "feel alive" Lua script against what mod-playerbots + the new memory-aware
chat now provide. Findings — **review-and-decide, not delete:**

| Script | Purpose | Verdict |
|---|---|---|
| `playerbot_bridge.lua` | the chat bridge | **KEEP** — it's the nervous system; now memory-aware |
| `bot_social.lua` | state-driven proactive outreach to players via `/playerbot/chat` | **KEEP — improved.** This is the Tier-2 reactive layer. It now rides the memory-aware path, so proactive whispers reference history. Complements the architecture rather than competing. |
| `bot_alive_chat.lua` | "Ding 22!" + LFG/General chatter | **TRIM.** Real playerbots actually level (real dings) and `RandomBotSayChance` drives chatter. The LFG/General flavor overlaps; keep the ding broadcast if it reads better, drop the rest. Low urgency. |
| `bot_zone_assist.lua` | teleport bots near humans so towns aren't empty | **REVIEW — conflicts.** Fights mod-playerbots' own `RandomBotTeleport` + `RandomBotGroupNearby=1` + `RandomBotInvitePlayer=1`. Likely redundant or actively counterproductive (yanking bots the engine is positioning). Test with it OFF first; retire if the engine's native spread suffices. |
| `soul_jobs.lua`, `soul_decide.lua`, schedule movement, `soul_*` | stationary creature souls | **KEEP** — bots don't use these; they drive the 60–70% stationary cohort. |

All `/npc/*` and `/soul/*` sidecar routes used by stationary souls stay. Nothing is deleted
in this pass — the audit is the deliverable; removal happens only after the consolidated
stack runs and each verdict is confirmed in-game.

## 9. Risks & open questions

- **AC base swap is the riskiest step.** The Playerbot fork diverges from vanilla; our
  custom RTS/economy SQL and any core assumptions must be re-validated against it.
  Do Phase 0 on a branch, keep the vanilla clone as backup.
- **Latency.** `/playerbot/chat` becomes as heavy as `/npc/talk` (~2–3s incl. embeddings).
  Fine for whispers (player-initiated, low rate); keep the 50% sample + cooldown on ambient
  `/say` so we don't 1 LLM-call every bot line. Reflection stays fire-and-forget.
- **Cost.** Adding memory to bot chat increases token use on the adventurer path, but the
  existing pause-when-empty + sampling + cooldowns bound it. Stationary-soul costs from the
  design doc are unchanged.
- **mod-playerbots control surface** for the Phase 3 compiler is unverified — the DSL
  vocabulary can only target what the engine actually exposes. Spike before building the DSL.
- **Gossip breaks for bots.** The eavesdrop query is creature-position-only; playerbots are
  `acore_characters`. Needs a parallel character-position path or a deliberate defer — see
  Phase 1 step 7. Memory/insight are unaffected.
- **Loose leash means less predictability.** By choice — programs set goals/dispositions and
  let playerbots improvise. Acceptable (the surprise is the point), but behavior won't be
  fully reproducible at the action level, only at the program level. Tight-script story beats
  when determinism actually matters.
- **Two memory keys?** Memory is keyed `(player_guid, soul_id)`. A bot-soul talking to
  *another bot-soul* isn't a "player" — decide whether bot↔bot uses the existing
  soul-to-soul conversation path (`335b744`) rather than the player memory table.

## 10. Suggested sequencing

Phase 0 (consolidate, unblocks everything) → Phase 1 (memory wiring, highest user-visible
payoff) → Phase 2 (identity) → Phase 3 spike (goals) → Phase 4 (cleanup). Phases 1–2 are
mostly plumbing on code that already exists; Phase 3 is the real new R&D.
