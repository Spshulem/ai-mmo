# Native activity audit

`06_native_activity_audit.lua` emits one `native_activity_sample` aggregate per minute. It reads at most 1200 current players and does not call the model, database, movement or gameplay controls. No names, GUIDs, chat or human locations are logged.

`souls` means cached mapped Playerbots, `bots_uncached` includes both unmapped and not-yet-cached bots. `humans` comes from native bot classification, not the unreliable world.observed player_present field. Read failures and truncated samples are explicit; do not interpret missing coverage as zero.

Soul counts include movement, combat, death, group membership, native LFG usage and any battleground queue. `in_pvp` requires a known PvP map plus native battleground instance ID; Warsong additionally requires map 489 and type 2. Team counts use native Alliance/Horde faction. The 50-59 bracket counts are population evidence, not complete admission eligibility. Counts are overlapping current-state observations, never objective progress, success, sale, or match completion. Minute sampling can miss short-lived states.

Keep hourly completed, partial and post-restart windows separate. Count observed samples and errors, inspect small aggregate samples, and record the native container start time. The consumed one-shot PvP marker must not be reset by this audit.
