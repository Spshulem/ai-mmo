# Data model

## `soul_player_profile`

One-to-one with `soul`. Stores profile mode, broad fictional region/timezone, age band, fictional occupation and life context, schedule, content/role preferences, skill/chat style, RP intensity, social traits, disclosure label, generator version, and stable seed. No precise location, employer, contact, account, or real-person identifier is allowed.

## `soul_population_state`

One-to-one with `soul`. `simulated` means durable background state only. `embodied` means a Playerbot body is admitted for scheduled/background play. `hot` means combat/human/group/LFG/instance priority. Admission reason and score make the decision auditable.

## `soul_public_chat_state`

One-to-one with `soul`. Stores last public time, channel, zone, and normalized SHA-256 message hash. It contains no prompt or secret and supports deterministic cooldown and duplicate suppression.

## Activity additions

`population.transition` records tier/reason/priority. `public_chat.posted` records bounded channel/zone/model provenance, not message content or private human identifiers.
