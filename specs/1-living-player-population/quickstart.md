# Living population quickstart

1. Keep `AI_MMO_PLAYERBOT_PUBLIC_CHAT=0` and `AI_MMO_PLAYERBOT_OVERNIGHT_CHAT=0`.
2. Apply ordered migrations with `./scripts/apply-ai-mmo-migrations.sh`.
3. Preview the profile distribution: `cd sidecar && bun run population:seed`.
4. Persist it only after review: `bun run population:seed -- --apply`.
5. Deploy sidecar and Lua, then verify `/population/status` and the Inspector privately.
6. Enable `AI_MMO_PLAYERBOT_PUBLIC_CHAT=1`, keep overnight off, restart worldserver, and observe with a human online for one hour.
7. Verify opposite profiles, reconnect memory, natural-language grouping, and a complete LFG dungeon run in the client.
8. For the explicit overnight test, set `AI_MMO_PLAYERBOT_OVERNIGHT_CHAT=1` and run:

```bash
AI_MMO_INSPECTOR_URL=http://127.0.0.1:8787 \
SIDECAR_INTERNAL_TOKEN="<private token>" \
bun run population:soak -- --hours 24 > population-soak.json
```

The token must come from the environment and must not be committed or pasted into evidence. Probe success is not client-visible proof. After 24 hours, also inspect restarts/OOMs/fatal logs, world tick latency, chat spacing/duplicates, group outcomes, one dungeon completion, and Inspector activity growth.
