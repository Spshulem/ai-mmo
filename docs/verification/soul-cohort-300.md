# 300-soul cohort rollout

Status: **300 soul-linked native characters verified online** on the existing realm on 2026-09-05 UTC. This is a deployment result, not a completed load certification.

## Current evidence

At implementation revision `ecd5c45`, operator test host passed TypeScript checking and all 161 sidecar tests (43 files, 991 assertions). The native patch compiled successfully and the resulting worldserver image was deployed with source revision `c4ea188` on 2026-09-05 UTC. Before maintenance, the soul, character, authentication and Playerbot databases were backed up together; the prior native image and configuration were retained privately.

The first nine bindings succeeded, and all nine programs received native strategy acknowledgements. Playerbots then created 250 additional characters through its native factory. Those were bound to unused generated souls with deterministic starter programs. Both binding reruns found zero unmapped candidates. The linked pool is now 301 characters across 30 owned accounts, retaining the original 42 mappings. Binding made zero model calls and no native character writes.

Observed short samples: 50 online souls at p95/p99 16/18 ms; 100 online souls initially 64/68 ms during startup, settling to 19/22 ms after approximately 86 seconds; 200 online souls at 18/21 ms. The final 300-online setting was independently verified by joining native online character rows to soul mappings, not inferred from configuration. There are 301 linked characters in the pool, with one spare. These samples are not the specified 15-minute warm-up plus one-hour human-load certification. All 301 native characters have persisted skills; only 76 have persisted spell rows in the initial query, so complete class spell availability is not certified by this deployment check.

The final sidecar health check passed with schema `025_living_world_work.sql` and a $10 daily budget. At 02:57:48 UTC, the budget ledger reported $0.063955 spent, $0 reserved and $9.936045 remaining. That is actual recorded spend for the UTC day, not a projected daily cost at 300 souls. No human was connected in the final population sample; client login, whispers and dungeon play remain explicit human verification tasks.

At 300 online souls, early native p95/p99 samples were 23/26 ms and 24/28 ms, with a maximum of 44 ms in the latter 500-tick window. Worldserver used approximately one CPU core and 3.6 GiB RAM, with a healthy sidecar around 90 MiB. These samples meet the absolute 100/200 ms candidate targets but **do not meet the plan's stricter relative-to-50-body target**; leave this cohort explicitly experimental, not production-certified. Program application is staggered: 177 distinct native acknowledgements and zero failed verifications were observed during the early final-startup sample. The deployed character count must not be presented as proof that every soul program has already acknowledged or that every class/gameplay path works.

The request is for soul-enabled characters, not merely synthetic database identities or anonymous Playerbots. Reuse the existing realm, profile store and soul mappings. The operator explicitly raised this deployment's shared model ceiling to **$10 per UTC day**, verified through the live health and budget endpoints; repository defaults are unchanged. Do not use the legacy direct-SQL character creation path for this expansion.

## Native creation and persistence

The pinned Playerbots factory creates characters through `Player::Create` and saves their native state. Its numbered account pool is explicitly owned by the operator. `DeleteRandomBotAccounts` must remain zero; new accounts must use random passwords. Account count is separate from concurrent population.

The default native maintenance loop can re-randomize level/gear and disband bot-led groups. The opt-in `AiPlayerbot.PreserveCharacterProgress = 1` patch skips that automatic alive-bot maintenance, including maintenance teleportation, but retains native AI, quests, combat and the existing death recovery. Explicit administrator initialization commands are not disabled. This is not a claim that all Playerbot recovery paths conserve currency/items or that dungeon orchestration is complete.

## Soul binding

`sidecar/scripts/link-native-souls.ts` defaults to a read-only preview. It enumerates exact numbered accounts, rejects privileged accounts and inconsistent prior mappings, and only considers native characters registered to random-bot accounts. It attaches unused generated souls with profiles, not established NPCs or characters with existing memories/programs. It never changes native characters, names, inventory or accounts. The unused soul's display facts adopt the native body's name/race/class. Existing soul mappings and profiles remain untouched.

Each new soul receives a schema-validated zero-model starter program preserving native autonomy. Later conversations and eligible recompiles use the existing shared model budget. No promise of 300 simultaneous LLM conversations under that budget is made.

Apply only during verified worldserver downtime, with a fresh backup and `SOUL_LINK_MAINTENANCE=world-stopped`. The online count is rechecked. Set `PLAYERBOT_ACCOUNT_PREFIX`, `PLAYERBOT_ACCOUNT_COUNT` (maximum 120) and `SOUL_LINK_MAX_NEW` (maximum 300 per batch). Review the dry run, start with 5–10 bindings, and verify native login, stable mappings, spell/skill initialization, strategy acknowledgements and progress before continuing. An idempotent rerun excludes already-linked characters.

## Acceptance boundary

Provisioning a pool and certifying concurrent load are separate. Record actual native online/mapped counts and world tick percentiles. The existing plan's human-client, progress, recovery and long-soak gates remain open unless exercised. Stop a failing ramp; preserve the previous playable cohort. Backups and raw character-level evidence stay private.
