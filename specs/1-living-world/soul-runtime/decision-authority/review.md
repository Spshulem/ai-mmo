# Review Report

## Review Scope

- Mode: code, limited to independent native battleground idle recovery.
- BuildBetter evidence: not applicable; direct requirements E1, E3 and E5 in the
  decision-authority specification govern this server-side repair.
- Baseline: `93a0e451eb6f0646db977fbfc108501b5d94e44f`.
- This review is not certification of the full living-world feature.

## Usability Review

Not a visual change. The operator-visible contract is that recovery of an old
attempt does not require eligibility or consent for a new match. Recovery without
a match receipt remains `ended_unverified`, not a completed battleground.

## Playwright Recommendation

- Needed: no. Native bindings, Lua callbacks and authenticated transaction tests
  exercise the relevant surface; a browser cannot prove native queue absence.
- Live acceptance must observe the installed reader, attribution, terminal
  reconciliation and reassessment without dispatching another queue operation.

## Code Review Findings

- Repaired, impact 7/10: `ReadSoulWarsongOpportunity` conflated observing prior
  queue absence with admission to a new match. Normal quest/group activity,
  level changes and world-update lag could indefinitely prevent reconciliation.
  Model backoff also suppressed evidence-only recovery. This affects the bounded
  pilot's unresolved attempts and can hold safe delivery. A later successful
  readiness window could recover some cases, but leveling out of the bracket
  does not self-repair. The regression reproduces the old failure.
- No remaining 6/10-or-higher finding identified within the changed code.
- `ReadSoulWarsongIdle` remains restricted to real in-world bot sessions in the
  fixed cohort, no BG/arena/queue, no pending session packets and no teleport.
  It is read-only. Native readiness, exact snapshot, independent choice and
  claim/dispatch checks for a new match are unchanged.
- Recovery uses a separate bounded cooldown; it does not reset model backoff,
  authorize another action, replay an uncertain packet or consume model budget.
  Callback checks preserve body, boot, publisher, snapshot, deadline and job
  identity. Older native images use the previous stricter reader, not an assumed
  idle result.
- The sidecar accepts bounded recovery-only level/instance snapshots while
  retaining existing boot/time and in-flight fencing, atomic event insertion
  and native completion verification. The new-match witness schema is unchanged.
- Review removed an incorrect test expecting `/decide` itself to validate the
  native pilot snapshot. That route's general envelope has never been the native
  admission gate. The actual Lua and native gates are tested directly instead.

## Coverage Matrix

| Contract | Task mapping | Evidence |
| --- | --- | --- |
| DA12, CL15: uncertain execution reconciles without replay | T09, T11, T38 | Native reader regression; Lua stale/busy/duplicate/timeout/identity cases; sidecar reconciliation tests |
| DA15, DA16: model failure/backoff cannot create authority | T07, T09, T11 | Recovery runs during model cooldown; preserves that cooldown and makes no new choice, claim or queue call |
| DA02, DA07, U5: new participation still requires independent choice | T13, T27 | Existing Lua choice/admission suites; recovery-only snapshot rejected by unchanged match witness schema |
| DA17, CL07, U8: failure remains distinct from success | T10, T36 | Unknown attempt produces `ended_unverified`; completion requires the existing native receipt verifier |
| DA18: preserve existing execution and history | T38 | No queue cancellation, restart, deletion, budget or cohort change in this patch; native rollout still requires safe admission |

## Verification

- Actual extracted native opportunity/idle binding compiles and passes, including
  non-bot, outside-cohort, queue/BG, pending packets, teleport and map denials.
- Registration patch applies, reverses cleanly and registers the reader once;
  all 183 runtime patches pass syntax validation.
- Focused sidecar tests: 25 passed, 672 assertions across five files.
- Remote Lua choice, admission and new recovery suites pass. The new recovery
  test fails against the baseline script at the intended readiness boundary.
- Real-database recovery coverage is updated but still requires remote execution.
- Exact-head hosted CI, full canonical native build, isolated database tests and
  safe installed/runtime verification are separate delivery gates.

## Verdict

Ready for publication and exact-head verification, not production acceptance.
Full remote verification requires existing resource headroom; native deployment
also requires current human/lease/queue safety evidence. Previously unresolved
attempts must not be cleared or replayed to bootstrap this repair. An installed
idle reader still does not prove a complete BG, quest, auction or other gameplay
lifecycle. Preserve all existing rollout and spending limits; do not merge.
