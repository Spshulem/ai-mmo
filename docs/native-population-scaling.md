# Native population scaling

The worldserver defaults to CPU scheduling weight 8192, configurable with
`AI_MMO_WORLD_CPU_SHARES` (1024 is Docker's ordinary weight). This gives the
latency-sensitive game loop a larger share when its host is busy; it reserves
no cores and does not change native load gates. Compare world tick latency,
host contention and lease-attributed gameplay outcomes after changing it.
More scheduling weight cannot compensate for an undersized host indefinitely.
This is relative priority under contention, not eight reserved cores: competing
containers may receive less CPU while the game loop is runnable. Check both
native worker CPU-wait time and world tick p95; high latency can leave approved
quest leases idle behind the unchanged execution gate. Do not certify gameplay
from improved scheduling metrics alone.

AI MMO keeps native Playerbots authoritative for character creation, levels,
talents, equipment, professions and world placement. Scaling never rewrites an
established character. The sidecar only prepares zero-model synthetic
identities and, while the world is stopped, binds those identities to unused
engine-created bodies. Bind every owned pool body, including any historical
standby above the active cap, so a random active slot can never rotate in
without a soul.

## Capacity model

- One numbered Playerbot account contains ten class-balanced characters.
- `AI_MMO_RANDOM_BOT_ACCOUNT_COUNT=300` supplies 3,000 native bodies on a clean
  install. An upgraded realm may retain an additional historical standby body;
  keep it mapped even though the active cap remains 3,000.
- `AI_MMO_MIN_RANDOM_BOTS` and `AI_MMO_MAX_RANDOM_BOTS` control active bodies.
- `AIMMO_PLAYER_LIMIT` is the total world-session ceiling, including bots.
  Keep it above the active-bot target; the shipped `3200` default leaves room
  for human testers at the supported 3,000-body ceiling.
- New bodies receive a durable one-time initialization marker. On their first
  live session, Playerbots assigns their level, talents, equipment, professions
  and location, then clears the marker. Existing bodies are not rerolled.
- The default new-cohort distribution reserves about 15% at level 80, 2% at
  level 1 and spreads the remainder across levels 1-80. Healer-capable class
  specs are weighted to about 22% of the ten-class template; factions remain
  approximately even through Playerbots' native account factory.

## Safe staged expansion

Create the identity capacity first. This command accounts for existing mappings
and reusable unbound identities, so it is safe to preview and rerun. Use the
actual owned-body count when it exceeds 3,000 because of a retained standby:

```bash
./scripts/compose.sh run --rm ai-mmo-sidecar \
  bun run scripts/scale-living-population.ts --target-embodied=3000
./scripts/compose.sh run --rm ai-mmo-sidecar \
  bun run scripts/scale-living-population.ts --target-embodied=3000 --apply
```

Ramp active capacity through 1,500, 2,000 and 3,000 rather than jumping in one
restart. At each tier, set the matching account count (150, 200, 300), run
`scripts/setup-playerbots-runtime.sh`, restart the worldserver, and wait for the
target login count and all one-time initialization markers to clear.

Gate each tier on:

- no restart, OOM or new fatal log signature;
- stable world update latency, CPU, memory and host swap;
- expected active and mapped population;
- useful Alliance/Horde, level-band and healer/tank/DPS coverage;
- healthy sidecar linkage, model budget and LFG telemetry.

Stop the worldserver before binding each newly initialized cohort. Preview the
exact bodies and identities, then apply a bounded batch:

```bash
./scripts/compose.sh run --rm --no-deps \
  -e SOUL_LINK_MAINTENANCE=world-stopped \
  -e SOUL_LINK_MAX_NEW=500 \
  -e PLAYERBOT_ACCOUNT_COUNT=150 \
  ai-mmo-sidecar \
  bun run scripts/link-native-souls.ts

./scripts/compose.sh run --rm --no-deps \
  -e SOUL_LINK_MAINTENANCE=world-stopped \
  -e SOUL_LINK_MAX_NEW=500 \
  -e PLAYERBOT_ACCOUNT_COUNT=150 \
  ai-mmo-sidecar \
  bun run scripts/link-native-souls.ts --apply
```

Increase `SOUL_LINK_MAX_NEW` only to the exact unmapped deficit for that tier.
After the final bind, require zero unmapped owned bodies rather than merely the
configured number of mappings.
The linker rejects a running world, privileged bot accounts, broken mappings
and identities that already have memories or behavior programs.

If any gate regresses, restore the prior active/account counts and restart. The
new characters and unused identities may remain safely offline for a later
retry; do not delete or rerandomize the established population.
