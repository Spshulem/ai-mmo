# Offline Classic decision comparison

Run `npx tsx --test scripts/classic-pairs.test.mjs` for synthetic seeds 1 and 2.
Run `node scripts/classic-pairs.mjs` for 32 frozen requests across eight separate evaluation seeds. Training overlap is unknown. Neither command sends gameplay traffic.
Run `node scripts/classic-pairs.mjs capture.json` to score a trusted, sanitized capture. See the test for the normalized JSON schema. Never mix fixtures into captures.

The two arm names are labels only. Before collecting, obtain the endpoint contract and independent trusted selector and trained build pins for each arm. Use only approved free requests with the dedicated injected key. Alternate arm order across seeds on identical request bodies and hash the exact JSON before adding routing metadata. Record wall time through body parsing. Keep failures. Never infer servedBuild, trained or fallback from request labels, HTTP success or an intent. The scorer trusts the capture producer for those fields. The current executive router discards serving metadata and can silently substitute local decisions. No live adapter is configured.

Completed counts structurally valid eligible decisions under this rubric. Hits reward continuing during combat, joining the listed battleground, launching the listed dungeon or pricing the quoted item respectively. These are single-step proxies. They cannot establish survival, dungeon completion or profit. Invalid actions count as zero hits. Missing, failed or unverified rows suppress the comparison. Latencies cover verified responses only. Delta is candidate minus baseline across all requests with a descriptive 95% percentile interval resampling whole seeds. Eight clusters give limited precision.

For rollback preserve the original executive URL, token reference, timeout and any upstream routing configuration. Remove the experiment selector, restore the snapshot, recreate the router and confirm the baseline served build with fallback disabled or independently excluded. The mock exercises URL restoration only. The documented /wow default alone does not prove v3.5 identity.
