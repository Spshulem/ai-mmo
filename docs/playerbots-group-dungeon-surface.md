# Playerbot Group and Dungeon Control Surface

This document pins the group/dungeon foundation to the runtime locked in
`runtime/playerbots.lock`:

- AzerothCore: `3258e4c78284076445843fd85e21e506dc10dd38`
- `mod-playerbots`: `da3237fa78549685c2531a5723503883da1b45b1`

The LLM is the intent interpreter and conversational layer. It may select only
one of the bounded commands below; Playerbots remains the deterministic body
that owns movement, combat, questing, roles, and dungeon mechanics.

## Verified command boundary

| Player request | Playerbots chat command | Verified behavior |
| --- | --- | --- |
| Invite/form a party | `invite` | The addressed bot invites the real player when Playerbots' safety and group rules permit it. |
| Fill a five-player party | `lfg 5` | Each command affects only its addressed bot. The adapter selects and contacts at most four eligible mapped nearby bots; Playerbots performs the final 1 tank / 1 healer / 3 damage validation. This is party formation, not a Dungeon Finder submission. |
| Follow the player | `follow` | Secured by Playerbots `ALLOW_ALL`; the adapter issues it only after verified adapter-join ownership (or GM security), same-group membership, and player leadership. |
| Hand dungeon lead to the tank | native `Group:SetLeader` | In party chat, the current human leader can say `tank lead`. The adapter requires one verified mapped tank, every member online and together inside the same dungeon instance, no combat, and a 2-5 player non-raid party. It observes the exact native leader change before naming the tank as the `/follow` target. |
| Leave the party | `leave` | The addressed bot leaves its current group. |

The source anchors are
`src/Ai/Base/Strategy/ChatCommandHandlerStrategy.cpp` (`invite`, `lfg`,
`follow`, and `leave`) and `src/Ai/Base/Actions/InviteToGroupAction.cpp`
(the 1/1/3 role envelope), under the pinned `mod-playerbots` checkout.

There is no verified, safe Playerbots chat command at this revision that lets
the LLM queue a human-led party for a specific Dungeon Finder dungeon or
override a bot's role. The real player who leads the group must select and
queue the dungeon in the WoW UI. Once queued, the bots deterministically answer
role checks and proposals and can teleport through the Dungeon Finder packet
handlers in `src/Ai/Base/Actions/LfgActions.cpp`.

Normal group invitations sent through the client are handled by Playerbots'
world-packet path. The adapter must never synthesize arbitrary bot commands,
claim a group-state transition before observing it, or substitute an LLM guess
for Playerbots' class/spec role selection.

Upstream `mod-playerbots` rejects a Dungeon Finder proposal when every member
is a Playerbot. The reconstruction overlay keeps that guard by default and adds
an explicit `AI_MMO_ALLOW_BOT_ONLY_LFG=1` autonomous-realm exception. It accepts
only an exact five-member proposal whose current members are all live
Playerbots; it does not bypass AzerothCore's compatibility, role assignment,
proposal, acceptance, teleport, encounter or completion state machines.

The one unavoidable UI boundary is Dungeon Finder submission itself: after the
party is formed, the human leader selects the dungeon and presses the queue
button in the 3.3.5a client. The pinned Playerbots packet handlers own bot role
checks, proposal acceptance, teleport, navigation, combat, and quest behavior.

After every member has entered the dungeon, the human can type `/p tank lead`.
The native group leader becomes the single verified tank, that tank stops
following the human, and the other Playerbots re-anchor to it. The human client
is never automated: target the named tank and use ordinary `/follow Tankname`.
If the party is split, in combat, outside a dungeon, missing a tank, or has
ambiguous tanks, no leadership change occurs and party chat reports the reason.

## Runtime configuration pins

`scripts/setup-playerbots-runtime.sh` writes the following settings after
validating that each key exists in the pinned distribution file:

| Setting | Value | Purpose |
| --- | ---: | --- |
| `AiPlayerbot.GroupInvitationPermission` | `1` | Permit the supported group invitation path. |
| `AiPlayerbot.KeepAltsInGroup` | `1` | Preserve eligible bot group membership across a player reconnect. |
| `AiPlayerbot.RandomBotGroupNearby` | `1` | Allow nearby random bots to group. |
| `AiPlayerbot.RandomBotInvitePlayer` | `1` | Allow a random bot to invite a real player. |
| `AiPlayerbot.InviteChat` | `1` | Enable invitation chat feedback. |
| `AiPlayerbot.SummonWhenGroup` | `0` | Preserve real travel and Dungeon Finder teleport semantics; never fake party convergence. |
| `AiPlayerbot.SyncQuestWithPlayer` | `1` | Keep grouped quest behavior aligned with the player. |
| `AiPlayerbot.ApplyInstanceStrategies` | `1` | Apply Playerbots' deterministic instance strategy set. |
| `AiPlayerbot.RandomBotJoinLfg` | `1` | Enable the module's random-bot LFG behavior. |
| `AiPlayerbot.RandomBotSuggestDungeons` | `0` | Keep autonomous suggestions from bypassing the grounded group flow. |
| `AiPlayerbot.EnablePeriodicOnlineOffline` | `0` | Avoid periodic removal of mapped souls during a session. |
| `AiPlayerbot.DisabledWithoutRealPlayer` | `0` | Keep mapped bots available through player disconnect/reconnect. |

## AI MMO adapter

`sidecar/src/playerbot-group.ts` owns the closed TypeScript intent and command
schemas. It recognizes ordinary language about party formation, following,
roles, queuing, leaving, and status, but emits only `invite`, `lfg 5`,
`follow`, or `leave`. It explicitly tells a grouped human leader to queue with
the client UI and never invents a role-override command.

`lua/scripts/playerbot_group.lua` is the bounded Eluna adapter. It rejects
anything outside the same four-command allowlist, sends accepted commands as
the real player so Playerbots applies its normal permission checks, suppresses
its own synthetic whispers, and polls real Eluna state (`GetGroup`,
`GetMembers`, `IsLeader`, `IsLFGGroup`, `IsUsingLfg`,
`InRandomLfgDungeon`, and `Map:IsDungeon`) for at most five seconds before a
truthful completion or timeout follow-up. Party fill scans no more than 16
nearby candidates, resolves their canonical soul mappings asynchronously, and
selects no more than four by class/spec role before sending one verified
`lfg 5` whisper to each. A follow request from an ungrouped player performs the
unsecured join first and sends `follow` only after the resulting native group
and conservative ownership proof are observed. If leadership or ownership is
not proven, it sends no secured command and says so.

`lua/scripts/playerbot_bridge.lua` is the sole Playerbot conversation hook. It
uses ALE `HttpRequest` for lookup and chat, serializes directed requests by
player/soul pair so two-turn memory writes remain ordered, and invokes the
adapter's closed dispatch closure only after the conversational acknowledgement
is emitted. NPC talk, trade, and nearby observation hooks use the same
nonblocking transport.

## Read-only acceptance evidence

`scripts/verify-playerbot-group-dungeon.sh` validates the pinned source,
adapter, documentation, and configuration without sending commands, changing
SQL, or restarting containers. For live evidence, the tester performs the
actions in the WoW client and captures the state after each phase:

```bash
./scripts/verify-playerbot-group-dungeon.sh --phase static --strict

./scripts/verify-playerbot-group-dungeon.sh \
  --target dev@<server-address> \
  --phase preflight \
  --player Testplayer \
  --bots Testtank,Testhealer,Testmelee,Testranged \
  --output /tmp/ai-mmo-group-preflight.json

./scripts/verify-playerbot-group-dungeon.sh \
  --target dev@<server-address> \
  --phase party \
  --player Testplayer \
  --bots Testtank,Testhealer,Testmelee,Testranged \
  --baseline /tmp/ai-mmo-group-preflight.json \
  --output /tmp/ai-mmo-group-party.json
```

Repeat the observational capture with `--phase queued`, `dungeon`,
`reconnect`, and `cleanup` as the client scenario progresses. Use `--strict`
only when every required actor and baseline is expected to be present. The
result is structured JSON containing each pass, failure, or incomplete gate;
it does not turn inferred chat intent into proof of an in-game transition.

## Reconnection and abandoned parties

Autonomous random Playerbots no longer send the native canned login/master
greetings to every returning human. This does not manufacture a replacement
conversation; soul chat continues to depend on actual chat events and context.

Ordinary parties (including five-player LFG groups) retain a five-minute grace
period while all human members are offline. Once that period expires, each
autonomous bot requests a normal native group leave and its ordinary solo AI
can resume. Any online human preserves the party, even in a different zone.
Short reconnects reset the grace. Bots defer leaving while a live party member
is fighting or the bot is dead or teleporting. Raids, battlegrounds, bot-only
parties, and player-controlled alts are excluded. Unknown member accounts fail
closed. Restarting the server starts a fresh grace period.

Verification must distinguish an `AI MMO party absence leave requested` log
from actual persisted departure and resumed activity. Test a short reconnect
(party retained, no four canned whispers), then an absence longer than five
minutes (native departures, solo activity), and an online second human (party
retained). Existing online parties are never dissolved merely because this
change was deployed.
