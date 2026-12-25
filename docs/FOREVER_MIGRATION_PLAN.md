# 3.3.5 → WoW Forever: one-to-one migration plan

Goal: everything the 3.3.5 realm does runs on WoW Forever with the same player
experience. Source of truth: the live 3.3.5 line (`codex/bg-idle-installer-context`
@ `1fef7549`, plus `feat/unified-soul-adapter-live`).

## Decisions (2026-11-10)

- Dungeon runs on Forever reach the instance through PlayerbotV2's `.bot dungeon` finder;
  soul consent, preparation, encounter, and loot authority stay as on 3.3.5.
- Every operator trial is ported, not only the continuous versions.
- The live 3.3.5 line is the single codebase for both realms; the separate Forever branch
  is merged into it and retired.
- PlayerbotV2 and TrinityCore are patched where needed, as patch files applied at build time.
- Decisions are shared sidecar code (`soul-runtime/`, `living-world/`) on both realms. 3.3.5
  keeps its Lua orchestration until each family is proven on Forever's controllers.

## What has to move

| Layer on 3.3.5 | Size | Forever has | Plan |
|---|---|---|---|
| Lua glue (`lua/scripts`, 85 non-RTS scripts) | ~18k lines | no Lua engine | Decisions move to sidecar controllers; engine reflexes move to `AiSoulBridge` C++ through adapter protocol v2 |
| Native C++ (`runtime/native`, 99 headers) | ~9.3k lines | ScriptMgr hooks + PlayerbotV2 API | Port to `AiSoulBridge`, family by family |
| Engine patches (`runtime/patches`, 247) | ~5.4k lines | — | 4 small TrinityCore patches + one PlayerbotV2 patch set (soul lease, command gate, trade initiate) |
| Sidecar `soul-runtime/` + `living-world/` | ~300 files | missing on Forever | Same code on both realms; add the core dialect to every game-schema query |
| ai_mmo schema | 84 tables | identical columns | Baseline Forever's migration ledger (025–043 already applied); add 2 missing indexes |
| Lua tests (99) | | | Decision tests → `bun test`; fence/receipt tests → C++ tests in `AiSoulBridge` |

## Protocol v2 (adapter)

- `adapter.hello{boot_id}`, `actor.session`, `PlayerRef.generation`, extended `BotState`.
- `soul.observe{guid, kinds[]}`: read-only native readers, results in `action.result.data`.
- `soul.lease.start | step | cancel` + `lease.update`: fenced, exactly-once native
  admission (boot, generation, native generation, snapshot, expiry; per-boot tombstones),
  engine-owned polling, terminal receipts copied verbatim.
- New events: `duel.event`, `player.loot_item`, `coordination.outcome`,
  `coordination.witness`, `native.time`, `chat.delivery`, witnessed observations.
- New actions: `bot.directed_chat`, `bot.group_chat`, `bot.coordinate`, `group.set_leader`,
  `group.invite`, `group.remove`, `bot.duel_challenge`.
- The 3.3.5 Lua adapter implements the same v2 contract, so both realms run one codebase.

## Families (native work on Forever)

| # | Family | Forever approach | Est. lines |
|---|---|---|---|
| F1 | Soul chat authority | PlayerbotV2 command gate + decision ledger | 200 |
| F2 | Directed chat, delivery, audience | whisper eligibility, channel moderation, audience predicate, peer select | 300 |
| F3 | Group command permits | extend `DispatchGroupAction` with decision ids | 150 |
| F4 | Coordination callouts + witnesses | `OnDamage`/`OnHitOutcome` attribution, follow sampling | 600 |
| F5 | Native time | PlayerbotV2 tick hook, world-tick percentile tracker | 450 |
| F6 | Owned quest execution | PlayerbotV2 external-commitment slot ("soul lease") | 1,800 |
| F7 | Dungeon preparation | five-body consent on group formation + instance entry | 900 |
| F8 | Dungeon formation/cohesion | tank lead, delegated leader, arrival cohesion, login preservation | 300 |
| F9 | Dungeon encounter motor | PlayerbotV2 combat lease, Spell cancel token (core patch) | 1,400 |
| F10 | Dungeon loot custody | loot gate + `OnLootItem` custody | 400 |
| F11 | Gathering | leased motor, autonomous gather suppressed | 400 |
| F12 | Owned auctions | commodity-aware listing, mail witness (core patch) | 1,200 |
| F13 | Professions/crafting | spell-completion observer (core patch) | 500 |
| F14 | Reagent travel | soul lease travel target | 300 |
| F15 | Material trade | PlayerbotV2 trade-initiate API, trade commit witness (core patch) | 550 |
| F16 | Meetings/rendezvous | permit registry, pair controller on soul lease | 900 |
| F17 | Duels | exclude soul bodies from ambient duels, pair motor | 400 |
| F18 | Warsong PvP | exclude soul bodies from queue filler, queue + scoreboard reads | 300 |
| F19 | Recovery / instance exit | leased hearth, walking exit | 300 |
| F20 | Party departure/absence | ledger + receipts | 350 |
| F21 | Objective/activity snapshots | adapter snapshot fields (replaces the port-8888 reader) | 250 |
| F22 | Population/cohort | config mapping, cohort allowlist | 150 |

Core TrinityCore patches: spell finish observer, trade commit observer, mail take
witness, exact-spell cancel token (~150 lines). PvP completion also needs
`Battleground.StoreStatistics.Enable = 1`.

## Sidecar work

- Core dialect for every game-schema query in `soul-runtime/` and `living-world/`:
  `character_queststatus_objectives`, `quest_objectives`, `quest_template_classic_level`,
  `quest_poi.Idx1`, `creature.id`, auction (`auction_items`, `auction_bidders`, renamed
  columns), auction mail subject/body formats, inventory slot layout (bags 30–33,
  backpack 35–62), phase ids instead of phase masks.
- Era tables: races incl. Forever's custom race 96 and cross-faction combos, classes, level
  cap 60, talent cap 51, profession list (no Jewelcrafting/Inscription), prompts
  ("WoW Classic" instead of "Wrath of the Lich King").
- Bot strategy: PlayerbotV2 personality/stance instead of mod-playerbots `nc`/`co`.
- Cohorts and all GUID allowlists rebuilt from Forever's soul-mapped characters.

## Classic content differences

| 3.3.5 | Classic equivalent (same experience) |
|---|---|
| Dungeon Finder queue, proposals, LFG teleport | Souls agree; PlayerbotV2's `.bot dungeon` finder forms the group and brings it to the instance |
| Death Knight tank seeding | Classic tank classes (Warrior, Druid, Paladin) |
| Draenei survivor rescue quest | none in Classic; dropped |
| Flying rendezvous legs | ground travel only |
| Jewelcrafting, Inscription | not in Classic |
| Item auctions for stacks | commodity listings |
| Frostweave demand trial items | Classic cloth/recipes |

## Order

1. Protocol v2, boot/session/generation, lease envelope; port `soul-runtime` + `living-world`
   with the core dialect; Lua adapter on v2.
2. Chat: authority, directed chat, coordination, General channel, LIVE deltas.
3. PlayerbotV2 soul lease, then the continuous quest hub, gathering, recovery, party departure.
4. Duels and Warsong.
5. Professions and trade, meetings and rendezvous, dynamic delivery.
6. Owned auctions.
7. Dungeon preparation, encounter, loot.
8. Parity soak on both realms; then 3.3.5 Lua scripts are reduced to the v2 adapter.

Each phase ships with its tests ported and is verified in game on Forever before the next.
