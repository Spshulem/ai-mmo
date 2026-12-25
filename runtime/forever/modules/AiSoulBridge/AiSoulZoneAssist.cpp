// SPDX-License-Identifier: GPL-2.0-or-later
// AiSoulZoneAssist - see AiSoulZoneAssist.h.

#include "AiSoulZoneAssist.h"
#include "AiSoulAdapter.h"
#include "AiSoulLeaseGate.h"

#include "Errors.h" // Required before rapidjson in TrinityCore (RAPIDJSON_ASSERT -> WPAssert)
#include "Player.h"
#include "WorldSession.h"

#include <rapidjson/document.h>

#include <cmath>
#include <cstdint>
#include <string>

namespace AiSoul::ZoneAssist
{

namespace
{

// bot_zone_assist.lua: (math.random() - 0.5) * 30 on each axis.
constexpr double kMaxOffset = 15.0;

std::uint64_t UintField(rapidjson::Value const& v, char const* key)
{
    auto it = v.FindMember(key);
    if (it == v.MemberEnd())
        return 0;
    if (it->value.IsUint64())
        return it->value.GetUint64();
    if (it->value.IsDouble() && it->value.GetDouble() > 0 && it->value.GetDouble() <= 9007199254740991.0 &&
        std::floor(it->value.GetDouble()) == it->value.GetDouble())
        return static_cast<std::uint64_t>(it->value.GetDouble());
    return 0;
}

/** A finite offset within +-kMaxOffset, else NaN. */
double Offset(rapidjson::Value const& v, char const* key)
{
    auto it = v.FindMember(key);
    if (it == v.MemberEnd() || !it->value.IsNumber())
        return std::nan("");
    double const d = it->value.GetDouble();
    return (std::isfinite(d) && std::fabs(d) <= kMaxOffset) ? d : std::nan("");
}

bool IsBotSession(Player const* p)
{
    return p && p->GetSession() && p->GetSession()->IsBot();
}

Adapter::ActionOutcome Fail(char const* error)
{
    Adapter::ActionOutcome r;
    r.error = error;
    return r;
}

Adapter::ActionOutcome BotTeleport(std::string const& json)
{
    rapidjson::Document a;
    if (a.Parse(json.c_str()).HasParseError() || !a.IsObject())
        return Fail("invalid_action");
    Adapter& adapter = Adapter::Instance();
    std::uint64_t const botGuid = UintField(a, "bot");
    Player* bot = adapter.FindPlayer(botGuid);
    Player* near = adapter.FindPlayer(UintField(a, "near"));
    if (!bot || !near || bot == near)
        return Fail("target_unavailable");
    if (!IsBotSession(bot) || IsBotSession(near))
        return Fail("ineligible");
    double const dx = Offset(a, "dx");
    double const dy = Offset(a, "dy");
    if (std::isnan(dx) || std::isnan(dy))
        return Fail("invalid_offset");
    // PlayerbotV2 soul lease: another holder drives this body.
    if (SoulHeldByOther(botGuid))
        return Fail("soul_lease_held");
    if (!bot->TeleportTo(near->GetMapId(), near->GetPositionX() + static_cast<float>(dx),
                         near->GetPositionY() + static_cast<float>(dy), near->GetPositionZ(), 0.0f))
        return Fail("teleport_failed");
    return {};
}

} // namespace

void Register(Adapter& adapter)
{
    adapter.RegisterAction("bot.teleport", &BotTeleport);
}

} // namespace AiSoul::ZoneAssist
