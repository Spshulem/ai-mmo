# Autonomous quest pairing: eligibility slice

`lua/scripts/02_quest_pairing.lua` is a read-only library, not an enabled group driver. It registers no timers and issues no model calls, invitations, follow commands, rewards or character mutations.

It returns short-lived evidence only for two distinct mapped native bots who are alive, out of combat, solo, without a pending invitation or LFG state, outside dungeons, within 60 units in identical faction/map/instance/phase/zone scope, at most three levels apart, and carrying the same unfinished, unrewarded quest. Work is bounded to 50 zero-indexed quest-slot reads per pair. Native errors fail closed. Candidate references use current session epochs and expire after 15 seconds; revalidation repeats the native checks.

Mapping is not ownership proof. This slice must not authorize bypassing the existing Playerbots master/leader constraints. Remaining work: native invite acceptance and ownership evidence, verified follow/quest strategy integration, bounded cohort scheduling, failure/expiry recovery and correlated joint-objective receipts. Do not classify candidate selection, group membership or an LLM promise as shared quest completion.

Executable tests cover humans/unmapped bots, death/combat, groups/invitations/LFG, dungeon/scope/distance/level mismatch, completed/rewarded/missing quests, slot bounds, stale handles, session change and expiry. Run `bash scripts/verify-chat-repair.sh` on the verification host.
