// SPDX-License-Identifier: GPL-2.0-or-later
// AiSoulWarsongCore - engine-free core of the Warsong PvP family (F18), ported from
// runtime/native/AiMmoSoulPvp.h (cohort parsing, enrollment, pilot eligibility) and
// AiMmoSoulPvpLua.h (the opportunity/idle snapshot and the one-shot queue marker).
// No TrinityCore includes, so tests/warsong.test.cpp builds it standalone.

#pragma once

#include <array>
#include <charconv>
#include <cstdint>
#include <string>
#include <string_view>
#include <system_error>

namespace AiSoul::Warsong
{

/** AI_MMO_SOUL_PVP_ALLIANCE_GUIDS / _HORDE_GUIDS: at most ten distinct positive uint32 ids (AiMmoSoulPvp::Cohort). */
struct Cohort
{
    std::array<std::uint32_t, 10> ids{};
    unsigned size = 0;
    bool valid = true;
};

/** AiMmoSoulPvp::Parse: comma separated, no blanks, no trailing comma; anything else is invalid. */
inline Cohort Parse(char const* config)
{
    Cohort result;
    std::string_view text(config ? config : "");
    if (text.empty())
        return result;
    while (!text.empty())
    {
        auto split = text.find(',');
        auto term = text.substr(0, split);
        std::uint32_t id = 0;
        auto parsed = std::from_chars(term.data(), term.data() + term.size(), id);
        if (!id || parsed.ec != std::errc{} || parsed.ptr != term.data() + term.size() || result.size == 10)
        {
            result.valid = false;
            return result;
        }
        for (unsigned i = 0; i < result.size; ++i)
            if (result.ids[i] == id)
            {
                result.valid = false;
                return result;
            }
        result.ids[result.size++] = id;
        if (split == std::string_view::npos)
            break;
        text.remove_prefix(split + 1);
        if (text.empty())
        {
            result.valid = false;
            return result;
        }
    }
    return result;
}

/** Both lists valid and disjoint (AiMmoSoulPvp::Selected's preconditions). */
inline bool Usable(Cohort const& a, Cohort const& h)
{
    if (!a.valid || !h.valid)
        return false;
    for (unsigned i = 0; i < a.size; ++i)
        for (unsigned j = 0; j < h.size; ++j)
            if (a.ids[i] == h.ids[j])
                return false;
    return true;
}

inline bool Contains(Cohort const& c, std::uint32_t guid)
{
    for (unsigned i = 0; i < c.size; ++i)
        if (c.ids[i] == guid)
            return true;
    return false;
}

/** AiMmoSoulPvp::Selected: the guid is in its own team's list (team 0 Alliance, 1 Horde). */
inline bool Selected(Cohort const& a, Cohort const& h, std::uint32_t guid, unsigned team)
{
    if (!Usable(a, h) || team > 1)
        return false;
    return Contains(team == 0 ? a : h, guid);
}

inline bool Selected(char const* alliance, char const* horde, std::uint32_t guid, unsigned team)
{
    return Selected(Parse(alliance), Parse(horde), guid, team);
}

/** Listed in either usable list: the gate fails closed until the body's team is known. */
inline bool Listed(Cohort const& a, Cohort const& h, std::uint32_t guid)
{
    return Usable(a, h) && (Contains(a, guid) || Contains(h, guid));
}

/**
 * The PlayerbotV2 queue gate (patch 0009) for a listed body: the 3.3.5 BGJoinAction refusal applies to Selected
 * bodies. A body whose team was never observed is gated (fail closed); an observed body exactly when Selected.
 */
inline bool QueueGated(Cohort const& a, Cohort const& h, std::uint32_t guid, bool teamKnown, unsigned team)
{
    if (!Listed(a, h, guid))
        return false;
    return !teamKnown || Selected(a, h, guid, team);
}

/**
 * The pilot bracket: Warsong Gulch's first level bracket, read from Forever's PVPDifficulty data for the map of the
 * Warsong battleground template (3.3.5: the hard-coded 10-19 bracket of the same battleground).
 */
struct Bracket
{
    std::uint32_t map_id = 0;
    std::uint32_t bracket_id = 0;
    std::uint32_t min_level = 0;
    std::uint32_t max_level = 0;
    std::uint32_t min_players_per_team = 0;
    std::uint32_t max_players_per_team = 0;

    bool Valid() const { return map_id != 0 && min_level != 0 && min_level <= max_level; }
};

/** AiMmoSoulPvp::PilotEligible: one bounded bracket inside the fixed cohort; a roster entry never substitutes for it. */
inline bool PilotEligible(Cohort const& a, Cohort const& h, bool fixedCohort, std::uint32_t guid, unsigned team,
                          unsigned level, Bracket const& bracket)
{
    return fixedCohort && bracket.Valid() && level >= bracket.min_level && level <= bracket.max_level &&
           Selected(a, h, guid, team);
}

/**
 * The opportunity / idle snapshot (AiMmoSoulPvpLua.h SoulWarsongSnapshot):
 * `native:guid:team:level:map:instance:phase:state:quest`.
 * Forever: native = the PlayerbotV2 BotAI instance serial (the body epoch the realm's native_generation reports),
 * phase = the lowest phase id, state = PlayerbotV2's primary BotState and quest = its current quest
 * (3.3.5: the mod-playerbots rpg status index and the DoQuest quest id).
 */
inline std::string Snapshot(std::uint64_t native, std::uint32_t guid, std::uint32_t team, std::uint32_t level,
                            std::uint32_t map, std::uint32_t instance, std::uint32_t phase, std::uint32_t state,
                            std::uint32_t quest)
{
    return std::to_string(native) + ":" + std::to_string(guid) + ":" + std::to_string(team) + ":" + std::to_string(level) +
           ":" + std::to_string(map) + ":" + std::to_string(instance) + ":" + std::to_string(phase) + ":" +
           std::to_string(state) + ":" + std::to_string(quest);
}

/** ReadSoulWarsongProgress only answers for the body epoch the snapshot was taken on. */
inline bool SnapshotOwnedBy(std::string const& snapshot, std::uint64_t native, std::uint32_t guid)
{
    std::string const prefix = std::to_string(native) + ":" + std::to_string(guid) + ":";
    return snapshot.rfind(prefix, 0) == 0;
}

/** Lower-case canonical UUID text (AiMmoSoulAuthority::ValidId). */
inline bool ValidId(std::string const& id)
{
    if (id.size() != 36)
        return false;
    for (std::size_t i = 0; i < id.size(); ++i)
    {
        if (i == 8 || i == 13 || i == 18 || i == 23)
        {
            if (id[i] != '-')
                return false;
        }
        else if (!((id[i] >= '0' && id[i] <= '9') || (id[i] >= 'a' && id[i] <= 'f')))
            return false;
    }
    return true;
}

/** One native attempt per decision, surviving restarts (QueueSoulWarsong's marker directory). "" when unusable. */
inline std::string MarkerPath(std::string const& logsDir, std::string const& decisionId)
{
    if (logsDir.empty() || !ValidId(decisionId))
        return {};
    std::string dir = logsDir;
    while (dir.size() > 1 && dir.back() == '/')
        dir.pop_back();
    return dir + "/ai-mmo-soul-pvp-" + decisionId + ".once";
}

/** Battleground status as ReadSoulWarsongProgress reports it. */
enum class Status : std::uint8_t
{
    None,
    WaitQueue,
    WaitJoin,
    InProgress,
    WaitLeave,
};

/** "completed" once the match ended (WAIT_LEAVE), else "entered". */
inline char const* ProgressPhase(Status s)
{
    return s == Status::WaitLeave ? "completed" : "entered";
}

/** The scoreboard is read while joining, running or ended, for the fixed cohort only. */
inline bool ScoreReadable(bool fixedCohort, Status s)
{
    return fixedCohort && (s == Status::WaitJoin || s == Status::InProgress || s == Status::WaitLeave);
}

} // namespace AiSoul::Warsong
