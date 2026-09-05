# Autonomous quest pairing: eligibility slice

`lua/scripts/02_quest_pairing.lua` is a read-only library, not an enabled group driver. It registers no timers and issues no model calls, invitations, follow commands, rewards or character mutations.

It returns short-lived evidence only for two distinct mapped native bots who are alive, out of combat, solo, without a pending invitation or LFG state, outside dungeons, within 60 units in identical faction/map/instance/phase/zone scope, at most three levels apart, and carrying the same unfinished, unrewarded quest. Work is bounded to 50 zero-indexed quest-slot reads per pair. Native errors fail closed. Candidate references use current session epochs and expire after 15 seconds; revalidation repeats the native checks.

Mapping is not ownership proof. This slice must not authorize bypassing the existing Playerbots master/leader constraints. Remaining work: native invite acceptance and ownership evidence, verified follow/quest strategy integration, bounded cohort scheduling, failure/expiry recovery and correlated joint-objective receipts. Do not classify candidate selection, group membership or an LLM promise as shared quest completion.

Executable tests cover humans/unmapped bots, death/combat, groups/invitations/LFG, dungeon/scope/distance/level mismatch, completed/rewarded/missing quests, slot bounds, stale handles, session change and expiry. Run `bash scripts/verify-chat-repair.sh` on the verification host.

## Native integration findings (September 5)

The pinned `Ai/Base/Actions/InviteToGroupAction.cpp` uses the real session invitation handler. Nearby invitations also require native grouping preference and exclude battleground/queued bots; the eligibility library now explicitly rejects those PvP states too. Live `RandomBotGroupNearby` was already enabled, so simply enabling that setting is not a fix for absent groups.

`Ai/Base/Actions/AcceptInvitationAction.cpp` checks requester security, invokes the native acceptance handler, verifies group membership, sets the inviter as master for random bots, resets strategies, and adds follow while removing LFG/BG strategies. Therefore bot-to-bot ownership is possible, not categorically prohibited. `Mgr/Security/PlayerbotSecurity.cpp` grants full group control to the actual master, not every same-group player.

`Bot/PlayerbotAI.cpp::GetGrouperType` selects fixed solo/member/leader preferences; `Ai/Base/Strategy/GroupStrategy.cpp` schedules nearby invitations. The exact effective strategy and grouping preference of the live cohort have not yet been sampled. Do not assume mapping proves command authority or enable the entire group strategy indiscriminately: it also schedules guild invitations, leaving distant groups and instance resets.

Next bounded integration: record effective native preference/strategy/master state for an eligible pair; dispatch a genuine native invitation, observe acceptance plus master identity, and verify follower movement and a shared quest objective. Retain timeouts, session freshness and explicit failure receipts. No synthetic group creation, ownership bypass, teleportation or claimed success based solely on command dispatch.
