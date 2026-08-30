# Population HTTP contract

All endpoints require the existing internal bearer token.

## `POST /population/admission`

Input: `soul_id` and boolean signals for nearby human, combat, group, LFG, instance, schedule, and recent relationship. Output: `tier`, `reason`, and integer `priority`. The route persists state and records transitions only when the decision changes.

## `GET /population/status`

Returns generated time, counts by population tier, and counts by profile mode. It exposes no secrets, prompts, exact private human data, or generated biography text.

## `POST /playerbot/chat`

Existing contract gains optional `zone_id`, `humans_online`, and `overnight_simulation`. Public channels may return HTTP 429 with `public_chat_suppressed` and a bounded reason. Callers must treat suppression as a normal no-op.
