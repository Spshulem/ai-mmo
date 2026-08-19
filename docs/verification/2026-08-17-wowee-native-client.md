# WoWee native client verification — 2026-08-17

Target: official WoWee v3.1.3 on Apple Silicon macOS, using legally supplied
3.3.5a assets and a private AI MMO deployment.

## Passed

- The downloaded application passed strict code-signature verification and
  Gatekeeper identified it as a notarized Developer ID build.
- WoWee loaded a WotLK 3.3.5 build 12340 asset manifest containing 199,230
  extracted files.
- The authentication and world endpoints were reachable over the private
  network.
- The demo account authenticated and WoWee enumerated its characters.
- The demo character entered Elwynn Forest; terrain, models, movement UI, chat, and
  audio-capable game state rendered natively.
- WoWee detected and enabled `AI MMO RTS HUD` v1.0.1.
- WoWee's addon API audit reported zero missing globals used by AIRTSHud.
- A WoWee fallback-compatibility bug in AIRTSHud's nested module initialization
  was reproduced, fixed, and verified after a full logout and world re-entry.
- `/airts show` rendered the complete preview HUD and `/airts hide` removed it
  outside an active match.
- Contextual proactive whispers from two mapped souls reached the demo
  character in the native client, proving the deployed server-to-client path.
- A player reply to a mapped soul produced a new contextual response in the
  client, proving the player-to-bot hook, sidecar turn, and bot-to-player return
  path end to end.

## Not yet passed

- `.rts solo 1 normal` was accepted and replied `[RTS] Reserving arena 1...`,
  but no match became active and the HUD did not receive match state. A cleanup
  attempt replied `[RTS] No active match.` The live deployment needs the latest
  runtime-auth/reconciliation fixes and a repeat of this gate.
- Group formation, LFG proposal, dungeon teleport, boss completion, and group
  cleanup were not completed during this native-client session. They remain
  one end-to-end Playerbot dungeon gate, not inferred successes.
- Direct shell access to the demo host was unavailable from the test
  workstation, so the live container SHA and reservation failure logs could not
  be inspected or redeployed in this run.

## Evidence discipline

This report does not contain credentials, private host addresses, local user
paths, Blizzard assets, screenshots with account data, or generated runtime
state. The server endpoint and account were configured only in the local client.
Heroic remains installed as a fallback and was not modified.
