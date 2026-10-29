# Review Report

## Review Scope

- Mode: code, limited to independent native battleground idle recovery.
- BuildBetter evidence: not applicable; direct requirements E1, E3 and E5 in the
  decision-authority specification govern this server-side repair.
- Baseline: `93a0e451eb6f0646db977fbfc108501b5d94e44f`.
- Installer follow-up baseline: `aa8d4fb885355225be44c0d322be99ef0cd72fda`,
  tree-equivalent to merge `771c4c9fb52ac573fc618510f7af955dbd099512`.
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
- Repaired, impact 7/10: the new registration patch used a file-boundary hunk
  that passed its one-line fixture but failed against the real interior Lua
  registry. Every canonical installation of the idle-reader repair stopped
  before compilation; retrying unchanged source could not recover. Authentic
  surrounding registration context fixes the installer without bypassing its
  applicability checks. The expanded fixture reproduces the old failure and
  covers relocated interior tables, actual installer repeat behavior, exact
  reversal and rejection of mismatched prerequisite context.
- No remaining 6/10-or-higher finding identified within this follow-up's patch,
  focused regression and review-document changes. This is not a full-product
  readiness verdict.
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
| DA12, CL15: recovery binding can actually be installed | T09, T38 | Old patch fails the interior-registry regression; repaired patch passes relocated, repeat-install and rollback checks plus applicability against the actual full native source |

## Verification

- Actual extracted native opportunity/idle binding compiles and passes, including
  non-bot, outside-cohort, queue/BG, pending packets, teleport and map denials.
- The original one-line registration fixture was insufficient. The follow-up
  applies against the full canonical source and realistic relocated interior
  fixtures, reverses exactly and registers the reader once across repeated
  calls to the actual installer helper. All 183 runtime patches pass syntax
  validation; syntax alone does not establish installation applicability.
- Focused sidecar tests: 25 passed, 672 assertions across five files.
- Remote Lua choice, admission and new recovery suites pass. The new recovery
  test fails against the baseline script at the intended readiness boundary.
- Full remote sidecar/database verification at `aa8d4fb` passed: 935 tests,
  9,624 assertions, full typecheck and all five database modes. The installer
  follow-up does not change sidecar, dependencies, native headers or Lua logic.
- Exact-head hosted CI, full canonical native build, isolated database tests and
  safe installed/runtime verification are separate delivery gates.

## Verdict

Ready for publication and exact-head verification, not production acceptance.
Full remote verification requires existing resource headroom; native deployment
also requires current human/lease/queue safety evidence. Previously unresolved
attempts must not be cleared or replayed to bootstrap this repair. An installed
idle reader still does not prove a complete BG, quest, auction or other gameplay
lifecycle. Preserve all existing rollout and spending limits; do not merge.

## Observation-delivery throughput follow-up

Scope: dungeon preparation hydration and its focused tests, based on `ff83233`.
Impact 8/10: every cohort snapshot could scan the entire retained peer history,
even when its finite preparation window was already closed. A read-only profile
measured 12,165 ms in the roster lookup, exceeding the unchanged 6,500 ms native
transport deadline. The native queue reached its 512-event cap and refused both
snapshots and failed-terminal enqueue attempts; 99 reviews were overdue despite
available background budget. Retrying the same historical scan does not recover
throughput as history grows.

The repair reuses the builder's exact admission-window checks before querying
and bounds peer history by that window's lower timestamp boundary. The existing
schema and database CHECK enforce observed time >= occurred time. Latest-row
ordering, boot/body/cohort identity, active-plan exclusion, role composition,
finite deadlines and all five independent consents are unchanged. No upper time
filter is added: a newer future observation still suppresses an older ready row.
No queue entries are removed, reordered or replayed; no timeout or concurrency
limit, native code, schema, provider, budget or gameplay flag changes.

The regression fails against the baseline and passes the repair: eight focused
tests, 97 assertions. The isolated MySQL regression compares the bounded query
against the original query across retained history and a newer invalid peer.
Its execution, full remote verification and exact-head CI remain delivery gates.
A read-only live-schema profile of the proposed SQL measured 6 ms for the roster
lookup and 56 ms for hydration; this is a query measurement, not deployed native
delivery, independent consent or gameplay acceptance. No additional 6/10-or-higher
finding was identified in this bounded query change.
