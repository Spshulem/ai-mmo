# Soul Inspector and Demo Evidence

## Goal

Make AI MMO's adaptive layer visible and independently verifiable while keeping
Playerbots authoritative for movement, combat, quests, groups, and dungeons.

## User stories

1. An operator can open a private Soul Inspector and see recent conversations,
   observations, program changes, group intents, fallbacks, and active souls.
2. An operator can compare two personas and see how the same deterministic body
   is configured to behave differently.
3. An overnight run leaves a durable, bounded activity history and a morning
   summary without requiring the dashboard to remain open.
4. A demo operator can run repeatable acceptance probes for cross-session
   memory, observation callbacks, natural-language grouping, LFG, and dungeon
   completion without treating source or HTTP checks as in-game proof.

## Security and privacy requirements

- The dashboard data API uses the existing sidecar internal bearer token.
- The static shell contains no data and may load without credentials.
- The token remains in page memory only; no cookies or browser storage.
- Activity records contain bounded operational metadata, never prompts,
  secrets, authorization headers, embeddings, or environment values.
- Player GUIDs are never returned by the inspector API.
- All SQL is parameterized and query bounds are schema-validated.
- The sidecar remains loopback/private-tailnet only.

## Acceptance gates

- Inspector API and UI contract tests pass.
- Publication and dependency security scans pass.
- The UI renders its disconnected and connected states in a real browser.
- Cross-session memory is demonstrated across a real reconnect.
- A player action is observed by one soul and affects a later callback.
- Natural-language grouping produces a bounded Playerbot action.
- A five-person role-balanced party queues, teleports, completes one dungeon
  objective, survives a reconnect, and exits cleanly.
- Two deliberately opposite personas produce visibly different programs and
  responses to the same prompt.

HTTP, database, and source evidence may support these gates but may not replace
the client-driven portions.
