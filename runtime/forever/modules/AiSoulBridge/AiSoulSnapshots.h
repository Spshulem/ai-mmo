// SPDX-License-Identifier: GPL-2.0-or-later
// AiSoulSnapshots - adapter readers for the objective/activity snapshots (F21).
//
// 3.3.5 serves these over the mod-playerbots remote command port (8888,
// mod-playerbots-objective-snapshot(-cadence), -travel-snapshot,
// -activity-diagnostics, and the quest cancellation export). Forever answers
// the same request through soul.observe readers `objective`, `activity` and
// `quest_cancellation`. Each returns {observed_at_ms, text} where `text` is the
// exact 3.3.5 line, so the sidecar parses both realms with one parser
// (sidecar/src/native-objective.ts, native-activity.ts,
// native-quest-cancellation.ts).
//
// Families append their own snapshot fields (owned quest commitment, reagent
// travel, rendezvous) and provide the quest cancellation export through the
// registration calls below; the line then carries exactly the 3.3.5 groups
// that family exports there.

#pragma once

#include <functional>
#include <optional>
#include <string>

class Player;

namespace AiSoul
{

class Adapter;

namespace Snapshots
{

/** Appends " key=value" tokens to the objective line (world thread). */
using ObjectiveFields = std::function<void(Player* bot, std::string& line)>;
void AddObjectiveFields(ObjectiveFields fields);

/**
 * Returns the full native-quest-cancellation-v1 line without read_ms, or
 * nullopt when no cancellation was observed (the reader answers unavailable=1).
 */
using QuestCancellationSource = std::function<std::optional<std::string>(Player* bot)>;
void SetQuestCancellationSource(QuestCancellationSource source);

/**
 * The travel-snapshot load group of 3.3.5 (reagent_lease, world_tick_max_ms and
 * the cached activity gates, then world_tick_last_ms / world_tick_p95_ms) for a
 * family that owns `reagent_lease`. PlayerbotV2 caches no activity gates, so
 * every gate is reported unobserved (timer 0).
 */
void AppendLoadGroup(std::string& line, bool reagentLease);

void Register(Adapter& adapter);

} // namespace Snapshots
} // namespace AiSoul
