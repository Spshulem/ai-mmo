# Benchmarks & Evaluation — Living World v3

> Full technical white paper & cross-model benchmark comparison: **[docs.openagi.sh/paper](https://docs.openagi.sh/paper)**

This page summarizes how we evaluated the Living World v3 runtime and the hosted online-learning decision model powering AI Souls in Classic WoW, alongside cross-domain chronological benchmarks run on the same blank-slate core.

## Why a Separate Local Decision Model (Instead of Context-Window LLMs)

Frontier LLMs operate over a fixed context window:

1. **Latency and cost at population scale:** Calling a frontier LLM at 1–3 seconds per turn for 1,000+ simultaneous characters is too slow and expensive for continuous MMO gameplay.
2. **No persistent online learning:** Once a context window fills or resets, a frozen model starts over. A character on day 30 repeats the same bad pulls and mispriced auctions it made on day 1.

In AI MMO, the C++ game core (`TrinityCore` / WoW Forever + `PlayerbotV2`) owns motor control, navmesh pathfinding (`mmaps`/`vmaps`), and legal combat. A thin JSON-over-HTTP decision model sits above it, running on CPU (`< 2 ms` per decision) and updating its parameters online as outcomes resolve (XP gained, kills, deaths, defensive saves, dungeon/raid runs, and Auction House trades).

All benchmarks below follow a strict **predict-then-update chronological protocol**: the model starts blank, logs its prediction before seeing the outcome, pays full error, and only then updates.

---

## 1. 23-Hour Live Classic WoW Soak (1,371 Peak Concurrent AI Players)

Recorded on a single machine running WoW Forever + Living World v3 with `AuctionHouseBot.Seller.Enabled = 0` (`0` fake vendor bot listings) and zero human players in the world:

| Metric | Measured (22.8 h / 1,366 min) |
| --- | ---: |
| Unique AI characters tracked | `2,274` (`27,282.8` character-hours) |
| Peak simultaneous online AI players | `1,371` (`353` at level 60) |
| Live HTTP routing decisions | `348,000 / 348,108` ok (`99.97%`) |
| Resolved outcomes fed back online | `263,883` |
| PvE kills / PvP kills / boss kills | `67,046` / `1,034` / `187` |
| Learned defensive casts / flee-saves | `46,736` / `362` |
| 5-man Classic dungeon runs launched | `1,272` (`11` unique dungeon bosses killed) |
| Classic raid launches (`MC` / `ZG` / `Onyxia` / `UBRS`) | `351` (`100` / `91` / `83` / `77`; `101` 16–20 player entries) |
| Fake vendor bot (`AHBot`) listings | `0` |
| `worldserver` RAM / CPU | `7.97 GiB` / `104%` (~1 core), `0` OOM kills |
| `sidecar` RAM / CPU | `186 MiB` / `14.4%` |

### Player-Driven Auction House (`Patch 0026`)

After fixing stackable trade-good counting (`AhListableCount`) and adding capital-city AH errands (`priority = 440` within `350y` of capital Auctioneers) with `AuctionHouseBot.Seller.Enabled = 0`:

- Live real-bot AH posting velocity jumped **~44×** vs. `0025`, holding **18–20 active listings across 9–12 unique AI sellers** (`Copper Ore`, `Ironweb Spider Silk`, `Malachite`, `Dark Rune`, BoE greens) with **`0` AHBot listings**.
- **Randomized seller A/B (honest status):** In the 23-hour soak, online-pricing sellers averaged **`+263` net copper per resolved listing** and **`+3.4 pp` clear rate** over frozen-pricing control sellers (`N = 68` active sellers), but the 95% cluster bootstrap confidence interval (`[-141c, +989c]`, two-sided `p = 0.47`) still crosses zero at `N = 68`. We report it directly as directionally positive and underpowered rather than claiming significance.

### Pathing & Obstacle Guard (`Patch 0027`)

- Straight-line terrain skims (`TryTerrainWalk`) previously checked line-of-sight only at `+1.5y` while ignoring M2 doodads, letting bots occasionally walk through wooden fences.
- Adding a waist-height (`+0.65y`) solid M2 obstacle check (`LineIsClearSolid`) refuses straight-skimming across fences, railings, and carts and routes around them via Detour `mmaps`.

---

## 2. Cross-Domain Chronological Benchmarks (400,000+ Real Events)

The same blank-slate online decision core was evaluated outside WoW on chronological sequential decision streams against frozen frontier LLMs, offline LoRA fine-tunes, and classical online baselines on identical inputs:

| Benchmark | Scale & Protocol | Online Model | Strongest Baseline | Latency / Footprint |
| --- | --- | --- | --- | --- |
| **150-User Activity Stream** | 150 unseen users, 30 days chronological | **`+0.371`** pooled index | Climatology `-7.468` · Frozen `-16.679` | `< 1 ms` CPU |
| **Live Autonomous Fleet Routing** | `22,702` transitions, 2 h delayed-outcome embargo | **`0.9592` AUROC** · **`98.81%`** confident acc | Frozen MLP `0.9186` · Frontier LLM `1,044 ms` | `0.25 ms` · `2.4 MB` |
| **Regime-Shift Reaction Prediction** | `15,628` turns across a 5× shift | **`0.864–0.866`** Stop AUROC | Frozen `0.822` · Frontier LLM `0.809` · 14B LoRA `0.641` | `0.41–0.67 ms` CPU |
| **Focus & Proposal Calibration** | `22,733` focus switches + `1,627` proposals | **`0.5022` MRR** · **`0.0357` NLL** (`0.9987` AUROC) | Recency `0.4679` · Heuristic NLL `0.1306` | `< 1 ms` CPU |

---

## 3. Running With Hosted, OpenAI, Local, or Zero-Model Setups

See **[docs/MODELS.md](docs/MODELS.md)** for full setup guides and honest performance/cost warnings across all four options:

- **Hosted Self-Learning Model (Recommended — Hosted API only, `10,000` free credits on signup at [docs.openagi.sh](https://docs.openagi.sh)):** Set `AI_MMO_V3_EXECUTIVE_URL=https://api.openagi.sh/wow` and `AI_MMO_V3_EXECUTIVE_TOKEN=<your-api-key>` for live online learning at 1,000+ bot scale.
- **OpenAI Decisions API or Any Cloud/Local LLM (Ollama, vLLM, LM Studio):** Run [`examples/routers/llm-router.ts`](examples/routers/llm-router.ts) or configure `OPENAI_BASE_URL` for local chat.
- **Zero External Model (`$0`, 100% offline):** Leave `AI_MMO_V3_EXECUTIVE_URL` unset to run on the built-in local drive engine.
