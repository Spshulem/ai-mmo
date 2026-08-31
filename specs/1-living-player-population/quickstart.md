# Living population quickstart

1. Keep `AI_MMO_PLAYERBOT_PUBLIC_CHAT=0` and `AI_MMO_PLAYERBOT_OVERNIGHT_CHAT=0`.
2. Apply ordered migrations with `./scripts/apply-ai-mmo-migrations.sh`.
3. Preview the profile distribution: `cd sidecar && bun run population:seed`.
4. Persist it only after review: `bun run population:seed -- --apply`.
5. Deploy sidecar and Lua, then verify `/population/status` and the Inspector privately.
6. Enable `AI_MMO_PLAYERBOT_PUBLIC_CHAT=1`, keep overnight off, restart worldserver, and observe with a human online for one hour.
7. Verify opposite profiles, reconnect memory, natural-language grouping, and a complete LFG dungeon run in the client.
8. For the explicit overnight test, set `AI_MMO_PLAYERBOT_OVERNIGHT_CHAT=1` and run the dedicated probe service:

```bash
./scripts/compose.sh --profile soak run --rm --no-TTY \
  ai-mmo-population-soak > population-soak.json
```

The token comes from the ignored root `.env`; do not paste it into commands or evidence. The dedicated service has no web-server health check, so its container state reflects the probe process rather than a nonexistent local sidecar. Probe success is not client-visible proof. After 24 hours, also inspect restarts/OOMs/fatal logs, world tick latency, chat spacing/duplicates, group outcomes, one dungeon completion, and Inspector activity growth.
