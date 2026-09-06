# Gameplay acceptance, not population targets

Keep 1000 mapped souls and the shared $10 per UTC-day cap. The September 6
request authorizes a fresh capped Warsong trial, one coordinated quest objective,
and an earned-item auction sale. Preserve all prior trial markers and progression.

## Ordered delivery gates

- [ ] Warsong 50-59: check native eligibility and both factions; prepare a unique
  trial marker using `scripts/prepare-pvp-retrial.py`; keep the native ten-minute
  recruitment lease, one-instance setting, and all other automatic queues off.
  Verify admission, balanced entry, objectives and terminal match result separately.
- [ ] Cooperation: a grounded offer and acceptance, native group membership,
  roles/following, and matching shared quest progress. An invitation is not success.
- [ ] Economy: observed earned item, native listing and deposit, buyer need and
  available funds, native purchase/item delivery, seller proceeds and fees. No
  injected stock or currency, duplicate dispatch or inference from disappearance.
- [ ] Awareness: persist goals, receipts and corrections across sessions; implement
  the three-tier memory lifecycle and authenticated Inspector provenance.
- [ ] Conversation: client-observed targeted /say and whispers, cross-channel
  relevance, truthful activity reports and follow-through. Preserve private audiences.

Run heavyweight tests on the game host in an isolated checkout. A trial config
change requires a private rollback copy, no connected humans before a required
restart, and a post-start health check. Never delete a consumed marker. If a trial
stalls, retain evidence and diagnose its first missing transition; do not repeatedly
rearm it or widen brackets. The preparation utility is configuration only, not a
server controller or proof of an actual game.

Quest-pair trials now observe the accepted group for up to 30 minutes, instead
of stopping at membership. Both members must still share that exact two-person
group and be nearby with the selected quest complete before emitting shared
completion evidence. Failure, changed membership and timeout are distinct. This
does not establish which member contributed which kill or prove conversational
recruitment. A separately authorized operator ID in the persistent log directory
can select a new one-shot trial without deleting the earlier claim.
