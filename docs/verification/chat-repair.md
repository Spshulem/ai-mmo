# Conversational continuity repair

Deployed to the existing operator test host realm on 2026-09-05 UTC, in PR #5. Sidecar runtime source is `5f7cfda224fc69678477d450b7b290533de3161a`; live Lua source is `7d3098f`, adding metadata-only public delivery diagnostics. The standalone Lua runner and updated failure-recovery regression tests also passed on operator test host at `7d3098f`. The compiled native audience patch is unchanged from the verified native build.

## Implemented in priority order

1. Directed whispers use fresh, session-checked actors after asynchronous work. Per-pair serialization, bounded queues, duplicate-callback guards, timeout fallback and correlated delivery outcomes replace unobserved stale-object delivery. A native accepted result is explicitly not proof that the client displayed the message.
2. General chat gets up to eight recent messages from verified native channel audiences, with a three-minute lifetime. Private whisper memory is never reused in public replies. A delivered quest-group offer can be accepted with phrases such as "im down" only by an actual recipient, with fresh session, distance, level and native group eligibility checks. Acceptance uses the existing ownership-checked native group path. Offers are transient, not durable commitments or dungeon orchestration.
3. Each conversation allows at most two synthetic replies, with global and per-bot cooldowns. Responders must have witnessed the source message and still share its native channel and world scope. Legacy canned suggestion advertisements are disabled for the deployed cohort; native combat, questing and group mechanics remain enabled.
4. Shared player-style instructions favor brief ordinary dialogue and profile voice over legacy fantasy biographies. Unsupported loot, portal and other action promises are disallowed; ungrounded proactive offer scenarios were removed. Prompt rules reduce bad dialogue but do not constitute proof that every generated line is natural.

## Verification

- operator test host TypeScript check passed at runtime revision `5f7cfda`.
- Full sidecar suite: 161 passed, zero failed, 993 assertions across 43 files.
- Four Lua suites passed: chat audience/session/context/offer boundaries, whisper delivery/queue/fallback, public two-reply conversation loop, and existing native group ownership/eligibility checks. Run with `bash scripts/verify-chat-repair.sh` where Lua 5.2 is installed.
- Pinned native core and ALE build passed with the new `SharesChatChannel` audience method. Sidecar image build passed. Both repaired images are running; previous images and a verified database/configuration backup are retained privately.
- Public soul chat was found disabled during activation. The deployment now explicitly enables `AI_MMO_PLAYERBOT_PUBLIC_CHAT=1` and retains `AI_MMO_PLAYERBOT_OVERNIGHT_CHAT=1`; the live Lua startup confirms both are true. Source defaults remain opt-in.
- At 04:15:17 UTC, the live database reported 300 online soul-linked native characters from a pool of 301. No human was connected. Sidecar health was ready and the daily model ceiling remained $10. The ledger reported $0.138185 spent and zero reserved for that UTC day; this is not a daily cost projection.
- At 04:22:23 UTC, the recent native log counters showed one public delivery at each depth 0, 1 and 2: an initial post and two bounded synthetic responses. The same bounded window also contained one suppressed request and one native rejection; these were not counted as successful deliveries. This is native execution evidence, not a claim that every attempt succeeds or that a human client displayed the exchange. The final population remained 300 online souls; the budget ledger showed $0.139061 spent, zero reserved and a $10 ceiling.
- GitHub verification passed for pushed source/tooling revision `e7b7e67`. The existing CI workflow was left unchanged because the GitHub token does not have workflow-edit permission; Lua suites were executed independently on operator test host.

## Human-client acceptance still required

Log in and whisper an online soul a short question; confirm the reply is visible and a follow-up retains context. Ask a question in General and inspect whether replies address it rather than change the topic. Accept a **newly delivered** quest-group offer with "im down" while nearby and eligible, then confirm an actual native invitation/group effect. Older canned advertisements are not retroactively treated as offers. Observe a short bot-to-bot exchange and confirm it ends rather than spirals.

Automated tests and native delivery telemetry do not replace these client checks. Full party-chat lifecycle hardening, persistent cross-session public context, raids, completed dungeon runs, player-driven auction activity and the broader living-world acceptance plan remain separate unfinished work.
