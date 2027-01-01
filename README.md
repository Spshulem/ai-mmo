# AI MMO — Living World for Classic WoW

Play World of Warcraft online — completely offline.

AI MMO adds an autonomous player population ("AI Souls") and a pluggable HTTP decision-router layer on top of **WoW Forever** (`TrinityCore forever` 1.60.x + `PlayerbotV2`) and **AzerothCore** (3.3.5a + `mod-playerbots`).

Every character in the world chooses its own routine instead of running scripted loops: leveling, questing, gathering herbs and ore, joining guilds, queuing 15v15 Battlegrounds, running 5-man dungeons and 20-player Classic raids, and trading on a 100% player-driven Auction House (`AHBot` disabled).

## Quick Start (WoW Forever — Living World v3)

Full step-by-step instructions (hardware sizing, `.env` setup, and client data extraction) live in **[docs/QUICKSTART_LIVING_WORLD.md](docs/QUICKSTART_LIVING_WORLD.md)** and **[docs/WOW_FOREVER.md](docs/WOW_FOREVER.md)**. Model choices (hosted self-learning API, OpenAI Decisions, local Ollama/vLLM, or zero-model offline) live in **[docs/MODELS.md](docs/MODELS.md)**. Live 23-hour soak results and cross-domain benchmarks live in **[BENCHMARKS.md](BENCHMARKS.md) · [White Paper & Model Benchmarks](https://docs.openagi.sh/paper)**.

```bash
# 1. Configure environment
cp .env.example .env && chmod 600 .env

# 2. Stage WoW Forever source + apply patches 0001–0027
export FOREVER_RUNTIME_DIR=/path/to/ai-mmo-forever-runtime
./scripts/setup-forever-runtime.sh --download
./scripts/setup-forever-runtime.sh --apply
./scripts/setup-forever-runtime.sh --check

# 3. Build and start MySQL, Sidecar, BNet, and Worldserver
docker compose \
  --project-directory runtime/forever \
  --env-file .env \
  -f runtime/forever/docker-compose.forever.yml \
  up -d --build
```

### What's Included in Living World v3 (`0001`–`0029`)

- **Autonomous Group Content & Classic Raid Mechanics (`0019`–`0023`, `0028`):** AI rosters form tanks, healers, and DPS for 5-man Classic dungeons (Deadmines, Scarlet Monastery, Zul'Farrak, Sunken Temple, Dire Maul, UBRS) and 20-player Classic raids (Molten Core, Zul'Gurub, Ruins of Ahn'Qiraj, Onyxia's Lair, Blackwing Lair). `0028` wires Classic Zul'Gurub (`map 309`) & AQ20 (`map 509`) boss progression into `RaidBrain`, removes human-only gates on raid wipe retreat and abandoned-encounter reset so bot-only raids recover and re-pull cleanly, extends DBM-style boss warnings across Onyxia/ZG/AQ20/BWL, and gives raid runs a 45-minute window.
- **Real-Player Chat & Chat-Driven Group Finding (`AI_MMO_LIVING_WORLD_CHAT`):** Bots recruit in General and LookingForGroup with grounded roster & role calls (`LFM SM Cath 3/5 need tank + healer`, `LFM ZG 14/20 need 2 healers + 4 dps`), reply and join via real `group.invite` (both bot-to-bot and human-to-bot when players reply `inv` / `lfg` / `lfm`), post throttled Trade announcements for real AH listings, and call out `/party` and `/raid` states (`oom drinking`, `ready`, `pulling`, `gz` on boss kills/dings, `mb run back` on wipes).
- **Real-Player Open-World Behaviors (`0029`):** Passing Priest, Mage, Druid, and Paladin bots cast drive-by buffs (Fortitude, Arcane Intellect, Mark of the Wild, Blessings), heals, combat assists, and rezzes for both human players and fellow open-world adventurers.
- **Live Battlegrounds & Twinks:** Active Warsong Gulch and Arathi Basin queues with bracket-capped matches (`0018`) and XP-locked twinks at 19/29/39/49.
- **100% Player-Driven Auction House (`0021`, `0026`):** Zero fake vendor bot (`AuctionHouseBot.Seller.Enabled = 0`). Gatherers list harvested herbs, ore, cloth, and BoE gear during capital errands; buyers bid on upgrades; prices move with live scarcity and undercuts.
- **M2 Obstacle Pathing Guard (`0027`):** Waist-height solid VMAP/M2 checks prevent straight-line terrain skims from clipping through fences, railings, and carts, routing cleanly via Detour `mmaps`.
- **Bring Any Model ([docs/MODELS.md](docs/MODELS.md)):** Connect our hosted self-learning model (recommended — hosted API at [docs.openagi.sh](https://docs.openagi.sh) with `10,000` free credits on signup), OpenAI's Decisions API, a local Ollama/vLLM/LM Studio model via `OPENAI_BASE_URL` and [`examples/routers/llm-router.ts`](examples/routers/llm-router.ts), or leave `AI_MMO_V3_EXECUTIVE_URL` blank to run 100% offline on the built-in local drive engine.

---

# AI MMO

AI MMO is an experimental, open-source agent layer for
[AzerothCore](https://www.azerothcore.org/) and
[mod-playerbots](https://github.com/mod-playerbots/mod-playerbots). It explores
what happens when a proven deterministic game bot becomes the reliable body of
an agent while a language model supplies the character, memory, goals, social
judgment, and occasional high-level intent.

The project does **not** ask a model to play every frame. Playerbots continues
to own movement, navigation, combat rotations, quest mechanics, group behavior,
and other timing-sensitive actions. The LLM operates through a small validated
command surface and cannot bypass the deterministic game rules.

## Thesis

Useful game agents need both halves:

- A deterministic body that can reliably navigate, fight, quest, group, recover,
  and keep operating when a model is slow or unavailable.
- An adaptive mind that can converse, remember people, form goals, express a
  persona, interpret ambiguous requests, and choose among bounded strategies.

AI MMO treats the LLM as a planner and policy compiler, not a real-time motor
controller. The model can influence *what* a bot is trying to accomplish and
*how it prefers* to approach a situation. Playerbots remains responsible for
executing legal game actions.

## What we are testing

The current research questions are:

1. Can a bot remember a conversation and refer to it naturally later?
2. Can persistent persona and goals produce behavior that feels coherent over
   many sessions rather than one prompt?
3. Can an LLM safely choose high-level Playerbot strategies without disabling
   the bot's autonomous baseline?
4. Can a human form a party with soul-enabled bots, quest with them, enter a
   dungeon, disconnect, return, and continue?
5. Can observations such as combat, quests, travel, death, groups, and nearby
   speech become useful memories without overwhelming the model or database?
6. Does deterministic fallback keep the world functional through model errors,
   timeouts, refusals, and rate limits?

The intended control loop is:

```text
world event or player conversation
              |
              v
     bounded context + memory
              |
              v
    LLM persona / goal decision
              |
              v
 validated intent or strategy delta
              |
              v
 deterministic Playerbot execution
              |
              v
  observation, acknowledgement, memory
```

## Main components

| Component | Responsibility |
| --- | --- |
| Playerbot core | Navigation, combat, questing, groups, LFG, recovery |
| Eluna/ALE Lua bridge | Nonblocking game events and validated command delivery |
| Bun/Hono sidecar | Conversation, memory, model calls, policy compilation |
| MySQL schemas | Souls, memories, goals, mappings, programs, observations |
| Playerbot programs | Bounded preferences layered on the mandatory autonomous baseline |
| Acceptance probes | Identity, conversation, group, dungeon, recovery, and safety evidence |
| Soul Inspector | Private provenance, persona comparison, demo gates, and overnight activity |

The upstream runtime is reconstructed from pinned commits in
[`runtime/playerbots.lock`](runtime/playerbots.lock). It is not copied into this
repository.

## Living player population

The next living-world layer is **under implementation**, not yet a complete autonomous MMO. Its default-off foundation adds policy/schedule previews, durable action receipts, asynchronous program delivery, and stricter observation privacy. See the [implementation backlog](specs/1-living-world/tasks.md) and [verified foundation/setup boundary](docs/verification/living-world-foundation.md). Full evening sessions, dungeon orchestration, guilds, native market loops, and a 1,000-body capacity certification remain open. New action execution cannot be enabled until native capabilities are certified.

The living-population layer makes mapped Playerbots feel like a varied MMO community instead of a crowd of fantasy NPCs. Each Soul receives a stable, fictional player profile: broad region and timezone, age band, fictional occupation, play schedule, preferred content and roles, skill level, chat cadence, social traits, and a 0–100 RP intensity. Player-like voices are the default; smaller cohorts mix in light or full character RP.

All profiles are synthetic and operator-visible as **AI-controlled synthetic players**. They must never copy a private identity or claim a real address, employer, account, or biography. Playerbots still owns movement, combat, questing, groups, LFG, and dungeons. The model only composes bounded dialogue and high-level behavior programs.

After applying migration `024_population_scale_budget.sql`, expand the durable
population with zero model calls, then seed/review any pre-existing profiles:

```bash
cd sidecar
bun run population:scale                         # preview target=1000
bun run population:scale -- --apply              # create simulated identities
bun run population:seed                 # distribution preview only
bun run population:seed -- --apply      # persist reviewed profiles
```

The default cost envelope is deliberately conservative: 1,000 persistent
Souls, no more than 50 embodied Playerbot characters on this single realm, and
a hard `$0.95` UTC-day circuit breaker across conversation, structured output,
embeddings, and optional RTS planning. When exhausted, LLM endpoints fail
closed while deterministic Playerbot questing, combat, grouping, LFG, and
dungeon behavior keeps running. This is a 1,000-person world, not 1,000
simultaneous model sessions or 1,000 ticking Playerbots.

Operators can inspect the current atomic ledger at `GET /population/budget`
with the private sidecar bearer token.

Public chatter is off by default. Enable it only after profiles are seeded and the private Inspector is reachable:

```dotenv
AI_MMO_PLAYERBOT_PUBLIC_CHAT=1
AI_MMO_PLAYERBOT_OVERNIGHT_CHAT=0
```

The sidecar suppresses public chat when no humans are online unless the explicit overnight flag is enabled, and enforces global, zone, per-Soul, and duplicate-message controls. See [the living population quickstart](specs/1-living-player-population/quickstart.md) for staged rollout and 24-hour acceptance.

## Living-world roadmap

The next scope turns these foundations into seven connected experiences:
real play sessions, action-grounded conversations, persistent friends and guilds,
complete dungeon evenings, a native player economy, purposeful population
distribution, and visibly different playstyles.

Start with the [living-world scope](specs/1-living-world/spec.md),
[implementation plan](specs/1-living-world/plan.md), and
[tracked tasks](specs/1-living-world/tasks.md). The first milestone is a convincing
Westfall/Deadmines evening and next-session reunion. The plan targets progressive
validation up to 1,000 concurrent native bodies under the shared model budget;
that capacity and these new experiences are **planned, not yet certified**.

## Optional RTS experiment

The repository also contains a small RTS game and the optional `AIRTSHud` addon.
It uses the same design principle: an LLM may compile an occasional strategy,
while an authoritative deterministic simulation owns resources, legality,
combat, timing, and victory.

RTS is disabled by default:

```dotenv
RTS_V2_ENABLED=0
```

You can run the complete soul/Playerbot stack without installing the addon or
enabling RTS. To include it, follow the optional section in
[`docs/INSTALL.md`](docs/INSTALL.md).

## Repository layout

```text
addons/AIRTSHud/     optional client-side RTS addon source
docs/                architecture, operations, and acceptance notes
lua/scripts/         Eluna/ALE world and Playerbot integration
modules/             original optional AzerothCore module scaffolding
runtime/             pinned upstream references, patches, Compose overlay
scripts/             setup, migration, extraction, and verification tools
sidecar/             Bun/Hono LLM and persistence service
sql/ai_mmo/          AI MMO-owned schemas and migrations
```

Native macOS users can also test with the independent WoWee client. See
[docs/WOWEE.md](docs/WOWEE.md) for asset, addon, connection, and smoke-test
instructions. AI MMO does not distribute WoWee or Blizzard game assets.

Generated client data, game clients, upstream checkouts, databases, runtime
volumes, logs, credentials, and model outputs are intentionally excluded.

## Getting started

Read [`docs/INSTALL.md`](docs/INSTALL.md). At a high level:

```bash
git clone <repository-url> ai-mmo
cd ai-mmo
cp .env.example .env

# Fill in the required API key and generate unique local secrets.
./scripts/install.sh --check
./scripts/install.sh --run
```

No client, MPQ, extracted map data, account, or credential is included. The
operator must provide a compatible, lawfully obtained client installation and
must review the upstream and platform terms that apply in their jurisdiction.

## Showing the AI layer

The [decision-authority implementation notes](specs/1-living-world/soul-runtime/decision-authority/implementation-status.md)
describe the experimental soul-owned decision ledger, isolated database tests,
and remaining native enforcement gates. Its directed-chat cohort is disabled
by default; current native autopilot is not full soul decision authority.

The private **Soul Inspector** makes the adaptive layer inspectable without
pretending that a language model is driving every game tick. After installation,
open `http://127.0.0.1:8787/inspector` and paste the locally configured
`SIDECAR_INTERNAL_TOKEN`. The token stays in page memory and is never written to
browser storage.

The dashboard shows:

- the provenance chain from player/world input through memory, model output,
  validated programs or intents, and deterministic execution evidence;
- durable conversation, observation, program, and group activity for overnight
  runs, including a “since you left” summary;
- current soul goals and compiled Playerbot strategies;
- side-by-side persona and disposition comparison; and
- explicit pending/passed/failed demo gates, recorded only after real in-game
  observation.

Print the exact five-part demo protocol with:

```bash
./scripts/verify-soul-demo.sh
```

The centerpiece is not generated dialogue by itself. It is the contrast between
two visible minds using the same reliable Playerbot body, durable memory across
sessions, observation-conditioned callbacks, and natural language that becomes
a bounded group action while Playerbots still owns the dungeon mechanics.

## Security model

- The database, SOAP interface, sidecar, and RTS operator API bind to loopback
  on the host by default.
- Game authentication and world ports are the only ports intended for player
  access.
- General Lua-to-sidecar calls, RTS commands, RTS runtime calls, and RTS
  operator calls use four distinct generated bearer tokens.
- Missing tokens and database passwords fail closed; there are no committed
  defaults.
- The inspector shell contains no deployment data; its API remains protected by
  the sidecar bearer token and never returns raw player GUIDs or prompts.
- Request bodies are bounded and request schemas are validated.
- LLM output is treated as untrusted and must pass strict schemas and command
  allowlists before reaching Playerbots or the RTS runtime.

See [`SECURITY.md`](SECURITY.md) before exposing any service or reporting a
vulnerability.

## Status

The source includes the integrated soul conversation loop, Playerbot strategy
compiler, observation hooks, group/dungeon adapter, migration ledger, optional
RTS v2 runtime, and test harnesses. Automated tests cover the major contracts.

Live, client-driven acceptance is a separate gate. A deployment should not
claim successful conversational recall, dungeon completion, or production RTS
behavior until its operator records those exact in-game tests.

## License and upstream software

Original AI MMO code is licensed under the GNU Affero General Public License,
version 3 or later. Third-party components retain their own licenses and
copyright notices; see [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md). The
source-publication boundary and the separate game-platform terms are explained
in [`docs/PUBLICATION.md`](docs/PUBLICATION.md).

This project is independent and is not affiliated with, endorsed by, or
sponsored by Blizzard Entertainment. World of Warcraft and Warcraft are
trademarks of Blizzard Entertainment. This repository contains no Blizzard
client software or game assets.

The open-source licenses governing this code do not grant permission to use
third-party games, services, trademarks, or content. Operators are responsible
for obtaining any permissions required for how they use or deploy the project.
