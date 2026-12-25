# Native authority inventory — first verified slice

Inspected 2026-09-14 against Playerbots checkout
`da3237fa78549685c2531a5723503883da1b45b1`, with installed AI MMO patches
from `aec1a3a4ad717cb95be8c329995ee2769662cc04`. This is source evidence,
not a claim that these paths executed in the live population. Paths below are
relative to the Playerbots module. T01 remains incomplete.

| Entry point | Current selection / dispatch | Required boundary and evidence |
| --- | --- | --- |
| `src/Ai/Base/Actions/AcceptDuelAction.cpp::Execute` | Reads opponent and flag from the native packet, cancels under its health/master rule, otherwise directly calls `HandleDuelAcceptedOpcode` and resets strategies. It does not consult the chat permit ledger. | Soul consent must bind the actual challenger, current duel request and session before acceptance. Preserve native eligibility checks. A reply or successful handler call is not duel start/end evidence. |
| `src/Ai/Base/Actions/LfgActions.cpp::JoinLFG` | Builds eligible dungeon candidates from the faction catalog, chooses native roles, caps the list at 50, and queues `CMSG_LFG_JOIN`. | Approved plan must constrain dungeon candidates, role and group ownership. Revalidate when the queued packet executes; enqueue is not queue acceptance, entry or completion. |
| `LfgJoinAction::isUseful` | Checks config, level, player control, group leadership, teleport, BG/queue, death and random-bot eligibility. | These are feasibility checks, not soul consent. Retain them alongside plan validation. Do not bypass them to force a trial. |
| `src/Ai/Base/Actions/ChooseRpgTargetAction.cpp::Execute` | Chooses from possible RPG targets and writes the selected `rpg target`; invalid selection resets the target. | Validate target against the current approved objective/batch and session lease at assignment. An empty candidate set must report blockage rather than select unrelated work. Movement is not progress. |
| `src/Bot/Factory/AiFactory.cpp` | Noncombat engine setup can add `new rpg`. | Strategy reconstruction must preserve plan scope. Removing the strategy alone does not provide an approved executor. |
| `src/Bot/RandomPlayerbotMgr.cpp::ProcessBot` | Scheduler paths invoke first-time randomization, later randomization and level teleport routines. | Classify initialization versus existing-character maintenance before changing behavior. Verify config/branch reachability and protect progression; no assertion here that these operations currently fire. |

## Next implementation boundary

Do not widen the chat allowlist to pretend it covers these independent paths.
Use a versioned foreground plan with actor/session identity, exact permitted
capabilities and targets, expiry and cancellation generation. Native feasibility
and combat/survival remain deterministic. Pending/unknown effects cannot be
reissued merely because a lease expires.

Before promotion, test refusal, missing plan, expired plan, reconnect, delayed
native packet and duplicate callback at each relevant execution point. Then
prove an approved solo objective with native progress/completion receipts.

## Inventory still open

This slice does not exhaust login/reset callers, automatic invitations, duel
initiation, travel selection, queue callbacks, maintenance, auctions, crafting,
trade, mail, or every Lua/sidecar dispatcher. Shadow instrumentation and a
complete capability matrix are not implemented by this document. No cohort
promotion or acceptance-task completion is authorized by these findings.
