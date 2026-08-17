# Ten Thousand Souls — Design Spec

**Status:** Draft (revised 2026-05-08 — expanded scope for Phase 2 adventurer cohort)
**Date:** 2026-05-07
**Owner:** Project contributors
**Stack:** AzerothCore (3.3.5a) + ALE/Eluna + Bun/Hono sidecar + MySQL + GPT-5.4 family

## 1. Vision

Make AI-MMO feel like a real, populated world *the player isn't the center of*. Ten thousand AI-driven souls live across both factions' cities and towns. Each is a unique character with persona, family, secrets, voice, daily routine, goals — and **a life that continues whether or not the player engages with it**.

Souls fall on a spectrum:

- **Stationary souls** (innkeepers, smiths, farmers, widows, children) — tied to a venue, work daily routines, gossip, hold the social fabric of a place.
- **Adventurer souls** (~30-40% of population) — full Playerbots with classes, levels, gear, gold, quest goals. They level, fight, party up, travel, die. They run their own daily life loops — go to dungeons, sell loot at the AH, save up for mounts, complain about wipes.

Souls remember players who interact with them. Souls reference each other through a real social graph. They earn and spend gold, accumulate gear, take and complete quests, negotiate, hire each other for tasks, form parties. Players entering the world should feel like they're joining a server already populated by 10,000 other players living their own stories — not a quiet zone full of question-mark dispensers.

The cost discipline: **deterministic behavior is free, LLMs fire only at moments that matter.** Walking, working, fighting, leveling, trading at markets, daily-loop decisions — all simulated. Conversations, negotiation outcomes, reflections, plot decisions — LLM. When zero players are online, the world pauses entirely.

## 2. Architecture overview

```
                    ┌─────────────────────────────────────────┐
                    │         10K SOULS (static persona DB)    │
                    │  name, persona, goals, schedule, family │  ← one-time gen
                    └─────────────────────┬───────────────────┘
                                          │
        ┌─────────────────────────────────┼─────────────────────────────────┐
        │                                 │                                 │
┌───────▼─────────┐              ┌────────▼────────┐               ┌────────▼────────┐
│  BEHAVIOR       │              │  ECONOMY        │               │  CHAT/INTERACT  │
│  (deterministic)│              │  (deterministic)│               │  (LLM, on demand)│
│                 │              │                 │               │                 │
│  P1: job emotes │              │  Gold flows     │               │  Player /say    │
│  P2: schedules, │              │  Shop inventory │               │  → soul lookup  │
│      adventurer │              │  Profession     │               │  → memory fetch │
│      bots, party │              │ AH/markets    │               │  → LLM call     │
│      formation, │              │  Quest rewards  │               │  → cached reply │
│      quest loops │              │  Soul gear/gold │               │                 │
│                 │              │  Negotiation    │               │  Player /trade  │
│  P3: hiring,    │              │  Real estate    │               │  → goal/persona │
│      cross-soul │              │                 │               │  → fair-price   │
│      contracts   │              │                 │               │  → LLM ratify   │
└─────────────────┘              └─────────────────┘               └────────┬────────┘
                                                                            │
                                                                  ┌─────────▼────────┐
                                                                  │  MEMORY          │
                                                                  │  per (player,    │
                                                                  │  soul):          │
                                                                  │  recent log +    │
                                                                  │  insight summary │
                                                                  └──────────────────┘
```

**Adapted from AI Town's Generative Agents pattern** (memory stream → reflection → planning → action), but redeployed for our scale and stack. **Revised 2026-05-08: pivoted to a tighter AI Town model after the original "triggered, not continuous" choice produced too-scripted behavior.**

| AI Town | Ours |
|---|---|
| Convex backend | AzerothCore (world) + MySQL (souls) + Hono sidecar (LLM) |
| Continuous per-agent tick (every frame) | **Per-soul tick every 30s, scoped to souls within ~50y of an online player.** Empty world is free; busy zone is ~$0.50/hr. |
| LLM-driven movement | LLM picks an *intent* (idle, walk_to_soul, start_conversation, rest, etc.); Eluna executes via creature movement APIs. |
| Reflection at end of every conversation | Reflection cron every 10 min; revisit per-conversation in v2. |
| Pause after 5min idle | Pause when **zero players online** (skips reflection, skips decision tick). |
| Vector embeddings | Phase 1: chat log + LLM summary (no vectors). Vectors via MySQL 8.4 `VECTOR` type if needed later |

## 3. Data model

New MySQL schema `ai_mmo`. Lives alongside `acore_world`/`acore_characters` on the same MySQL instance.

```sql
-- Communities: extended families, work crews, neighborhoods, guilds.
-- Generated first, then populated with souls. Anchors the social graph.
CREATE TABLE community (
  id           BIGINT PRIMARY KEY AUTO_INCREMENT,
  name         VARCHAR(128) NOT NULL,
  kind         ENUM('family','work_crew','guild','neighborhood','drinking_circle','cult','militia') NOT NULL,
  zone         VARCHAR(64) NOT NULL,        -- e.g. "Stormwind Trade District"
  description  TEXT NOT NULL,                -- LLM-generated backstory
  story_arc    TEXT,                         -- ongoing narrative thread
  created_at   TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- A soul: one persona, bound to one creature spawn (creature.guid in acore_world).
CREATE TABLE soul (
  id              BIGINT PRIMARY KEY AUTO_INCREMENT,
  creature_guid   INT NOT NULL UNIQUE,        -- FK to acore_world.creature.guid
  creature_entry  INT NOT NULL,                -- which generic body template (acore_world.creature_template.entry)
  name            VARCHAR(64) NOT NULL,
  persona_json    JSON NOT NULL,               -- the heavy persona blob (see §4)
  primary_goal    VARCHAR(255),                -- "level to 80", "open a bakery", "PvP grind"
  faction         ENUM('alliance','horde','neutral') NOT NULL,
  is_playerbot    BOOLEAN NOT NULL DEFAULT 0,  -- phase 2: true if running as a Playerbot
  spawn_zone      VARCHAR(64) NOT NULL,
  created_at      TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_creature_guid (creature_guid),
  INDEX idx_zone (spawn_zone)
);

-- Soul ↔ community membership (many-to-many).
CREATE TABLE soul_community (
  soul_id      BIGINT NOT NULL,
  community_id BIGINT NOT NULL,
  role         VARCHAR(64),                    -- "matriarch", "apprentice", "drinker"
  PRIMARY KEY (soul_id, community_id),
  FOREIGN KEY (soul_id)      REFERENCES soul(id) ON DELETE CASCADE,
  FOREIGN KEY (community_id) REFERENCES community(id) ON DELETE CASCADE
);

-- Soul ↔ soul relationships (named edges in the social graph).
CREATE TABLE soul_relationship (
  src_soul_id  BIGINT NOT NULL,
  dst_soul_id  BIGINT NOT NULL,
  kind         VARCHAR(64) NOT NULL,           -- "spouse","child","best_friend","rival","employer","secret_lover"
  notes        TEXT,
  PRIMARY KEY (src_soul_id, dst_soul_id, kind),
  FOREIGN KEY (src_soul_id) REFERENCES soul(id) ON DELETE CASCADE,
  FOREIGN KEY (dst_soul_id) REFERENCES soul(id) ON DELETE CASCADE
);

-- Per-(player, soul) chat memory. Append-only.
CREATE TABLE memory (
  id             BIGINT PRIMARY KEY AUTO_INCREMENT,
  player_guid    INT NOT NULL,                 -- acore_characters.characters.guid
  soul_id        BIGINT NOT NULL,
  speaker        ENUM('player','soul') NOT NULL,
  content        TEXT NOT NULL,
  importance     TINYINT NOT NULL DEFAULT 5,   -- 1-10, used to decide what gets summarized
  ts             TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_pair (player_guid, soul_id, ts),
  FOREIGN KEY (soul_id) REFERENCES soul(id) ON DELETE CASCADE
);

-- LLM-distilled summary of what a soul "knows" about a particular player.
-- One row per (player, soul). Updated nightly by reflection cron.
CREATE TABLE insight (
  player_guid   INT NOT NULL,
  soul_id       BIGINT NOT NULL,
  insight_text  TEXT NOT NULL,                 -- "Throgg has visited 4 times, asked about my missing daughter"
  trust_level   TINYINT NOT NULL DEFAULT 5,    -- 1-10, drifts based on interactions
  last_updated  TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (player_guid, soul_id),
  FOREIGN KEY (soul_id) REFERENCES soul(id) ON DELETE CASCADE
);

-- Server-wide events souls can gossip about. Phase 2.
CREATE TABLE world_event (
  id          BIGINT PRIMARY KEY AUTO_INCREMENT,
  kind        VARCHAR(64) NOT NULL,            -- "raid_first_kill","war_declared","royal_event"
  description TEXT NOT NULL,
  ts          TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_ts (ts)
);
```

## 4. Persona schema (heavy)

Each soul's `persona_json` follows the full structure agreed in brainstorming:

```json
{
  "name": "Marla Brightwood",
  "race": "Human",
  "gender": "F",
  "age": 47,
  "occupation": "Innkeeper",
  "location": {
    "zone": "Goldshire",
    "venue": "Lion's Pride Inn",
    "stationary": true
  },
  "family": [
    { "name": "Tom Brightwood",   "relation": "spouse",   "soul_id": 4123, "alive": true },
    { "name": "Anna Brightwood",  "relation": "daughter", "soul_id": null, "alive": "unknown",
      "notes": "vanished 3 weeks ago" }
  ],
  "relationships": {
    "Marshal Dughan": { "soul_id": 8821, "stance": "trusts" },
    "Smith Argus":    { "soul_id": 4124, "stance": "old grudge" }
  },
  "communities": [101, 207],
  "schedule": {
    "morning":   "baking bread, brewing",
    "afternoon": "running the inn",
    "night":     "closing up, gossiping with regulars"
  },
  "personality": "Warm but tired. Worries about Anna constantly. Drinks too much after closing.",
  "voice": {
    "dialect": "slight country burr",
    "verbal_tics": ["calls everyone 'love'", "sighs before bad news"]
  },
  "values": ["family above all", "fairness", "hates Stormwind nobility"],
  "secrets": ["knows the Defias agent who visits is using a fake name"],
  "gossip_topics": ["Stormwind politics", "missing kids in Westfall", "who's sleeping with whom"],
  "recent_events": [
    "Anna disappeared 3 weeks ago",
    "raided by Defias once last month"
  ],
  "faction": {
    "loyalty": "Alliance, but distrusts SI:7",
    "hatreds": ["Defias Brotherhood"]
  },
  "arc": "From hopeful → grieving → becoming dangerous as she searches for Anna"
}
```

`soul_id` cross-references make the social graph real and discoverable. A player who hears "Anna" can search for her, and Tom (also a real soul) will independently mention his missing daughter and grieving wife.

## 5. Soul generation pipeline

A one-time process, run by `scripts/generate-souls.ts`:

1. **Allocate population.** Pick spawn zones across both factions' cities and towns. Total 10k. Distribution:
   - Stormwind: 2,000
   - Orgrimmar: 1,500
   - Ironforge: 1,500
   - Thunder Bluff: 800
   - Darnassus: 800
   - Undercity: 800
   - Major towns (Goldshire, Brill, Razor Hill, Sen'jin, Astranaar, Crossroads, Booty Bay, Sentinel Hill, Auberdine, etc.): ~2,600
2. **Generate communities first** (~800 communities). For each zone, GPT-5.4 generates a roster of community blobs (families, work crews, drinking circles) with names, kinds, and rough story arcs.
3. **Generate souls as community members.** For each community, GPT-5.4 fills in 5–15 specific souls who are members. The community blob is given as context, ensuring cross-references are consistent.
4. **Cross-reference resolution.** After all souls are generated, resolve `family[].soul_id` and `relationships.*.soul_id` by matching names within the same community. Flag and discard dangling references.
5. **Spawn placement.** For each soul, allocate a `creature.guid` and a position (X, Y, Z, O) inside the spawn_zone. SQL bulk insert into `acore_world.creature` with one of ~50 generic `creature_template` entries (human-male-noble, orc-female-merchant, etc.).
6. **Loners.** 10% of total quota generated as standalone souls (not in any community) for variety.

**Estimated one-time cost:** ~10k souls × ~1.5k tokens each (gpt-5.4) ≈ 15M tokens ≈ **$50–100 once**.

## 6. Behavior layer (deterministic)

### Phase 1 — job-loop emotes

A new AzerothCore module `mod-soul-jobs` reads each soul's persona on creature spawn and sets a periodic `/me` emote loop matching the occupation:

- Innkeeper: pours an ale, wipes the bar, hums a tune, greets a regular
- Smith: strikes the anvil, plunges steel into the trough, examines a blade
- Baker: kneads dough, slides bread into the oven, dusts flour from her apron
- Town guard: scans the street, salutes a passing officer, mutters about the night shift

The emote text is randomized from a small pool (4–8 lines per occupation, batch-generated once and stored in `soul.persona_json.job_emotes`). Zero LLM cost at runtime.

### Phase 2 — Adventurer cohort (Playerbots) + schedules

The big one. The world stops feeling like a quiet question-mark dispenser when 30-40% of souls are *playing the game alongside the human player*.

**Adventurer souls (~30-40% of population)** are realized as Playerbots — actual character rows in `acore_characters` that level, travel, party up, fight, and die. Their persona governs:
- **Class/race choice**: matches persona race + occupation (a "former blacksmith's apprentice turned adventurer" → human warrior; a "scrappy errand runner" → human rogue)
- **Goal-driven daily loop**: `primary_goal` drives activity selection. "Level to 80" → grind quests. "Save 500g for a horse" → run dungeons. "Find Hester" → travel west, ask NPCs, follow leads.
- **Gear and gold**: each adventurer soul has its own inventory and gold pool, persisted across sessions
- **Quest progress**: take, advance, and complete real AC quests (or LLM-narrated mini-quests for personal goals)
- **Party formation**: adventurer souls grouped by zone/level form parties to do dungeons. Party composition emerges from social graph (Brom is more likely to party with friends than strangers).
- **Death and consequences**: when an adventurer soul dies, they res at the graveyard like a player; if they die to a player attack, persona reacts (grudge, fear, revenge)
- **Conversation**: same `/npc/talk` pipeline. Adventurers can be talked to mid-quest ("what are you doing out here?"), often have richer conversation (more events to reference).

**Stationary souls (~60-70%)** stay as creatures with job loops, schedules, and gossip:
- **Time-of-day schedules**: an innkeeper wakes early, opens the inn, runs lunch trade, closes at night. Movement between waypoints is deterministic (Eluna `MoveTo`).
- **Working emotes** (Phase 1): `mod-soul-jobs` keeps emotes flowing
- **Hiring** (Phase 3): can offer odd jobs to nearby adventurer souls or players

**Goal engine** (sidecar service): every soul has a `primary_goal` and a `current_intent` (what they're doing right now). Once per server-day per adventurer soul, an LLM call (gpt-5.4-mini) decides today's activity given goal, persona, gold, gear, and recent events. Cost: ~10k × $0.001 = **$10/day** if every adventurer is active. Realistically far fewer fire on quiet days.

**World event reactions** (batch LLM, off-peak): when a `world_event` row is added, batch-generate 1-2 gossip lines for souls who'd care (matched against persona faction/values/community). Stored in a `world_event_response` table; surfaced in next chat with that soul.

### Phase 3 — Living economy + cross-soul interaction

Souls trade with each other and with players. Money flows between them, gear changes hands, and players can disrupt or participate in the economy.

**Production / consumption sim** (deterministic, runs once per server-day):
- Each working soul produces N units of their good (smith → 3 daggers, baker → 12 loaves, farmer → 50 eggs)
- Each soul consumes food/drink/services based on schedule
- Output goes into `soul_inventory`; consumption draws from `soul_inventory` of supplier souls

**Adventurer economy** (deterministic per-soul daily roll):
- Adventurer souls earn gold from quests and grinding (formula based on level/class)
- Spend gold on food, gear upgrades, training, repairs
- Visit auction house (NPC AH proxy) to sell loot, buy gear

**Negotiation** (LLM-driven, on demand):
- When a player initiates a trade with a soul, sidecar's `/npc/trade` evaluates the offer against:
  - Soul's `primary_goal` (does this trade help?)
  - Persona greed/fairness values
  - Fair-market price (lookup table by item)
  - Trust level for that player
- Response: accept, counteroffer, or refuse — with an in-character line ("By my reckoning, that's worth two coppers more, mind you")
- See §7.5 for pipeline

**Cross-soul interaction** (batched, off-peak LLM):
- Souls in same community periodically (LLM-driven once/day per community) generate small interaction events: a merchant hires a carter to load a wagon, an innkeeper buys supplies from a farmer, two adventurer souls argue over loot
- These events become `world_event` rows that surface in subsequent player chats and influence relationships
- Adventurer souls may form ad-hoc parties via this mechanism

**Player real estate**:
- Players buy an unowned shop/house (UI: golem realtor NPC at city center)
- Soul who lived/worked there either gets fired, retires, or relocates (LLM-decided based on persona)
- Player can hire other souls to staff the establishment
- New `soul_employment` table tracks who works for whom

**Hiring** (deterministic + LLM ratify):
- Souls and players can both hire other souls for tasks (deliver this letter, help me with this quest, mind the shop)
- Wage is negotiated via `/npc/trade`-style flow
- Completion delivers gold + reputation

## 7. Chat & memory pipeline

When a player /says within range of a soul:

```
1. Eluna `npc_chat.lua` catches the chat event
2. Looks up the soul row by creature.guid (HTTP call to sidecar /soul/<guid>, cached in Lua)
3. POSTs to sidecar /npc/say with:
   - soul_id, persona_json
   - player_guid, player_name
   - last 10 memory rows for (player_guid, soul_id)
   - insight row for (player_guid, soul_id)
   - any unfaded world_event rows from last 24h that this soul cares about
4. Sidecar builds the prompt, calls gpt-5.4-mini, returns the line + memory diff
5. Sidecar appends to `memory` table: one row for player's message, one for soul's reply
6. Eluna calls `creature:SendUnitSay(reply, 0)` so the NPC speaks in-game
```

**Latency budget:** target <3s end-to-end. gpt-5.4-mini typical 1.5–2.5s, plus 200–500ms for DB round trips.

**Caching:** the sidecar's existing TtlCache (60s) keys on `(soul_id, hash(player_message))` to absorb repeat queries cheaply.

**Pause-when-empty:** the sidecar subscribes to a `players_online` count via a worldserver SOAP poll every 30s. When the count hits 0, all LLM calls are short-circuited (cached/stub responses) and reflection cron is the only LLM activity.

## 7.5. Negotiation pipeline (Phase 3)

When a player opens a trade with a soul (or initiates a hire/sell flow):

```
1. Eluna catches the trade-attempt event
2. POSTs to /npc/trade with:
   - soul_id, player_guid
   - offered_item(s), requested_item(s) or gold amount
   - context: zone, recent player↔soul memory, soul's current goal
3. Sidecar:
   a. Looks up fair_market_price for items (table seeded from AH data)
   b. Evaluates "soul valuation": fair price × (1 ± greed_modifier) × goal_alignment × trust_modifier
   c. Calls gpt-5.4-mini with persona + valuation + offer → structured output:
      { decision: 'accept' | 'counter' | 'refuse', counter_gold: int | null,
        say: in_character_line, mood_delta: -2..+2 }
4. Sidecar applies decision:
   - accept → execute trade, update soul gold/inventory, record memory
   - counter → present counter to player UI, await response
   - refuse → reject trade, soul says line
5. mood_delta updates trust_level on the (player, soul) insight row
```

**Cost:** structured output, ~300 tokens, ~$0.0005/trade with mini. At 1000 trades/day = **$0.50/day**.

**Goal alignment matters:** a soul saving for a horse will refuse food trades but be eager to sell rare gear cheap if it accelerates the goal. A soul in grief will refuse most trades curtly. This emerges from persona + goal, not hard-coded.

## 8. Reflection (nightly cron)

Once per server-day (off-peak hour, e.g., 04:00 server time):

For each `(player_guid, soul_id)` pair with new `memory` rows since the last `insight.last_updated`:

1. Pull all memory rows since the last insight
2. Pull current `insight.insight_text` and `trust_level`
3. Send to GPT-5.4 with a "summarize what you know about this player" prompt
4. Update `insight` row with the new summary and adjusted trust_level

**Cost:** at peak, maybe 1k souls × 5 unique players each × 1 reflection/day × ~$0.005 (gpt-5.4) = **$25/day** if the world is busy. Realistically much less (most souls aren't talked to).

**Compaction:** memory rows older than 30 days are pruned if their content has been folded into the insight (the insight retains the gist).

## 9. Cost analysis

| Item | Frequency | Per-call | Monthly @ realistic load | Monthly @ peak |
|---|---|---|---|---|
| One-time soul generation | once | ~$0.005 | ~$30 once | — |
| /npc/talk (chat) | 10k/day | $0.001 | ~$300 | ~$3,000 |
| Reflection cron | nightly | $0.005 | ~$30 | ~$750 |
| **P2** Adventurer goal-engine (daily intent) | 3–4k/day | $0.001 | ~$120 | ~$120 |
| **P2** World event gossip (batch) | per event | $0.05 | ~$5 | ~$30 |
| **P3** /npc/trade (negotiation) | 1k/day | $0.0005 | ~$15 | ~$45 |
| **P3** Cross-soul interaction batch | nightly | $0.05 | ~$15 | ~$50 |
| **Total ongoing** | | | **~$485/mo** | **~$4,000/mo** |

Pause-when-empty cuts night/idle costs by ~80%. The peak number assumes 100+ active players continuously.

## 10. Phasing

### Phase 1 — "It feels alive" (~2–3 weeks)
- Soul generation pipeline (communities → souls → spawn placement) ✓ MVP working
- 10k souls in MySQL, spawned in cities/towns across both factions
- `mod-soul-jobs` for deterministic emote loops ✓ MVP working (keyword pools, Goldshire)
- Eluna chat routing with persona + memory + insight ✓ working live in Goldshire
- Nightly reflection cron
- Pause-when-empty

**Done = walk into Stormwind, talk to anyone, they're a unique person who remembers you.**

### Phase 2 — "They have lives" (~4–6 weeks after P1)
**The big phase — souls go from set dressing to active inhabitants.**

- Adventurer cohort: ~30-40% of souls become Playerbots with class/race/level/gear/gold
- Goal engine: per-soul `primary_goal` drives daily activity choice via daily LLM call
- Adventurer behaviors: questing, dungeon parties, AH usage, leveling
- Time-of-day schedules for stationary souls (move between waypoints by hour)
- Party formation from social graph (friends/communities party together)
- World event reactions (batch gossip line generation on event)
- Adventurer death → res mechanics, persona-driven reaction
- LLM-generated per-soul emote pools replacing hand-written keyword pools
- Mod-soul-jobs ↔ schedule integration (innkeeper opens at sunrise, closes at midnight)

**Done = log in at 3am server time and Goldshire is half-asleep but alive: a few drunks at the inn, a baker firing the oven, two adventurer souls returning from a Deadmines run arguing about loot. None of it is for you.**

### Phase 3 — "Living economy + cross-soul interaction" (~6–8 weeks after P2)
- Daily production/consumption simulation (smith → daggers → buyers)
- Adventurer economy (loot → AH → gear upgrades → savings goals)
- `/npc/trade` LLM-ratified negotiation pipeline
- Soul-owned shops with dynamic prices reflecting supply/demand
- Player-buyable real estate / businesses with hire-staff flow
- Cross-soul interactions (batched, off-peak): hiring, contracts, romance, feuds
- Quest goals get LLM-narrated for personal arcs ("find Hester" → real quest chain)

**Done = a player can buy a bakery, hire a soul to run it, sell to other souls, watch a feud spark between two adventurer parties over loot, and observe a merchant hire a carter to deliver a letter. The world has internal life that doesn't depend on the player.**

### Phase 4 — "World agency" (post-Phase 3, exploratory)
Open-ended, scope to be revisited:
- Souls with sufficient level/gold can become PvP threats (a goal-driven adventurer rivalry that progresses to attack)
- Politics: factions within cities form, lobby, schism
- Player reputation propagates through the social graph (saving Hester earns gratitude across the Alderwicks and their connections)
- Voice/TTS for chat (Eleven Labs)
- Soul-driven plot generation: a soul's `arc` actually progresses (a grieving merchant becomes a dangerous vigilante)

## 11. Open questions / future work

- **Voice/TTS** (Eleven Labs or similar): would require a client-side patch to play synthesized audio for NPC chat. Out of P1.
- **Vector memory**: MySQL 8.4 has `VECTOR`. If the chat-log + summary pattern proves insufficient (NPCs forget too much), promote `memory.embedding` to a real vector column with HNSW index.
- **Cross-faction interactions**: souls in major cities are faction-locked. A future expansion: traveling souls (caravans, diplomats) that cross factions.
- **Player ↔ player observation by NPCs**: a soul who saw player A help player B should know about it. Requires a "world observation" memory channel separate from chat.
- **Anti-abuse**: rate-limit player-to-soul chat to prevent token-burning attacks. Per-player QPS cap in sidecar.
- **Persona drift**: if a soul's behavior contradicts its persona over time (memory contradicting persona), do we update the persona? Probably not in P1; revisit in P3.

## 12. Tech inventory (additive)

**Phase 1:**
- MySQL schema `ai_mmo` (current: community, soul, soul_community, soul_relationship, memory, insight, world_event, generation_run)
- Sidecar routes: `/npc/talk` (DB-backed) ✓, `/healthz` ✓, `/npc/say` (legacy/kept for sim)
- Eluna scripts: `00_bootstrap.lua` ✓, `npc_chat.lua` ✓, `soul_jobs.lua` ✓
- TypeScript scripts: `generate-souls.ts` ✓, `persist-souls.ts` ✓, `talk-test.ts` ✓
- Per-soul `creature_template` rows (entries 80001+) with custom name + display ID ✓

**Phase 2 additions:**
- New tables: `soul_class` (level/class/race for adventurer cohort), `soul_gold`, `soul_gear` (slot → item_id), `soul_party` (group membership), `world_event_response` (LLM-generated reactions)
- Sidecar routes: `/soul/<guid>/intent` (today's intent), `/world/event` (event handler), `/reflect` (cron-triggered)
- Sidecar job: `pause-when-empty` poller, `goal-engine` daily cron
- AzerothCore modules: `mod-soul-jobs` (full version), `mod-soul-bots` (Playerbots integration)
- TypeScript scripts: `place-spawns.ts` (generic placement), `materialize-adventurers.ts` (soul → character row), `generate-emotes.ts` (per-soul LLM emote pools), `nightly-reflection.ts`, `daily-intent.ts`

**Phase 3 additions:**
- New tables: `soul_inventory` (items + counts), `soul_employment` (employer→employee + wage), `soul_contract` (one-off task contracts), `market_price` (fair-value lookup, AH-seeded)
- Sidecar routes: `/npc/trade` (negotiation), `/soul/hire` (offer-task)
- AzerothCore module: `mod-soul-economy`
- TypeScript scripts: `daily-production.ts`, `daily-consumption.ts`, `cross-soul-interactions.ts`
- Optional: admin web UI (browse souls, view social graph, view economy flows, override personas, manage real estate listings)

No changes to: existing `azerothcore` clone, `mod-eluna`, base AC schemas — all additions are additive.
