# 300-soul cohort rollout

Status: implementation and native verification in progress; no 300-body capacity claim yet.

## Current evidence

At implementation revision `ecd5c45`, buildbot3 passed TypeScript checking and all 161 sidecar tests (43 files, 991 assertions). The read-only live linker preview identified nine owned, unmapped native characters and nine unused synthetic identities; it performed zero database writes and zero model calls. The native patch applies cleanly to the pinned source. Its image build is still pending dependency downloads, so compilation and runtime behavior are not certified. No live mappings, account limits or feature flags have been changed by this rollout.

The next live gate is the nine-character binding trial after the progress-preserving native build passes. Only then provision the additional native account pool, bind its characters, and increase observed concurrency in stages. Native creation can leave a small spare pool beyond the concurrent target; report linked pool size separately from actual online soul count.

The request is for soul-enabled characters, not merely synthetic database identities or anonymous Playerbots. Reuse the existing realm, profile store, soul mappings and $0.95 UTC-day model ceiling. Do not use the legacy direct-SQL character creation path for this expansion.

## Native creation and persistence

The pinned Playerbots factory creates characters through `Player::Create` and saves their native state. Its numbered account pool is explicitly owned by the operator. `DeleteRandomBotAccounts` must remain zero; new accounts must use random passwords. Account count is separate from concurrent population.

The default native maintenance loop can re-randomize level/gear and disband bot-led groups. The opt-in `AiPlayerbot.PreserveCharacterProgress = 1` patch skips that automatic alive-bot maintenance, including maintenance teleportation, but retains native AI, quests, combat and the existing death recovery. Explicit administrator initialization commands are not disabled. This is not a claim that all Playerbot recovery paths conserve currency/items or that dungeon orchestration is complete.

## Soul binding

`sidecar/scripts/link-native-souls.ts` defaults to a read-only preview. It enumerates exact numbered accounts, rejects privileged accounts and inconsistent prior mappings, and only considers native characters registered to random-bot accounts. It attaches unused generated souls with profiles, not established NPCs or characters with existing memories/programs. It never changes native characters, names, inventory or accounts. The unused soul's display facts adopt the native body's name/race/class. Existing soul mappings and profiles remain untouched.

Each new soul receives a schema-validated zero-model starter program preserving native autonomy. Later conversations and eligible recompiles use the existing shared model budget. No promise of 300 simultaneous LLM conversations under that budget is made.

Apply only during verified worldserver downtime, with a fresh backup and `SOUL_LINK_MAINTENANCE=world-stopped`. The online count is rechecked. Set `PLAYERBOT_ACCOUNT_PREFIX`, `PLAYERBOT_ACCOUNT_COUNT` (maximum 40) and `SOUL_LINK_MAX_NEW` (maximum 300). Review the dry run, start with 5–10 bindings, and verify native login, stable mappings, spell/skill initialization, strategy acknowledgements and progress before continuing. An idempotent rerun excludes already-linked characters.

## Acceptance boundary

Provisioning a pool and certifying concurrent load are separate. Record actual native online/mapped counts and world tick percentiles. The existing plan's human-client, progress, recovery and long-soak gates remain open unless exercised. Stop a failing ramp; preserve the previous playable cohort. Backups and raw character-level evidence stay private.
