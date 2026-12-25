// SPDX-License-Identifier: GPL-2.0-or-later
// AiSoulInterrupts - see AiSoulInterrupts.h.

#include "AiSoulInterrupts.h"
#include "AiSoulAdapter.h"

#include "Errors.h" // Required before rapidjson in TrinityCore (RAPIDJSON_ASSERT -> WPAssert)
#include "Player.h"
#include "SharedDefines.h"
#include "Unit.h"

#include <rapidjson/document.h>
#include <rapidjson/stringbuffer.h>
#include <rapidjson/writer.h>

#include <atomic>
#include <cmath>
#include <string>

namespace AiSoul::Interrupts
{

namespace
{

// Off until the sidecar's interrupts controller asks for it (3.3.5 registers event 12 only
// when AI_MMO.ENABLE_LEGACY_INTERRUPTS is set). Every XP gain of every player would
// otherwise crowd the bounded outbox.
std::atomic<bool> g_giveXp{ false };

double Finite(float v) { return std::isfinite(v) ? static_cast<double>(v) : 0.0; }

Adapter::ActionOutcome Configure(std::string const& json)
{
    Adapter::ActionOutcome r;
    rapidjson::Document a;
    if (a.Parse(json.c_str()).HasParseError() || !a.IsObject())
    {
        r.error = "invalid_action";
        return r;
    }
    auto it = a.FindMember("give_xp");
    g_giveXp.store(it != a.MemberEnd() && it->value.IsBool() && it->value.GetBool(), std::memory_order_release);
    return r;
}

} // namespace

void Register(Adapter& adapter)
{
    adapter.RegisterAction("interrupts.config", &Configure);
}

void OnGiveXP(Player* player, unsigned int amount, Unit* /*victim*/)
{
    if (!player || !g_giveXp.load(std::memory_order_acquire) || !Adapter::Instance().Enabled())
        return;
    rapidjson::StringBuffer buf;
    rapidjson::Writer<rapidjson::StringBuffer> w(buf);
    w.StartObject();
    w.Key("kind"); w.String("player.give_xp");
    w.Key("player");
    {
        std::string const ref = Adapter::PlayerRefJson(player);
        w.RawValue(ref.c_str(), ref.size(), rapidjson::kObjectType);
    }
    w.Key("amount");   w.Uint(amount);
    w.Key("hp_pct");   w.Double(Finite(player->GetHealthPct()));
    w.Key("mana_pct"); w.Double(Finite(player->GetPowerPct(POWER_MANA)));
    w.EndObject();
    Adapter::Instance().EmitEvent(std::string(buf.GetString(), buf.GetSize()));
}

} // namespace AiSoul::Interrupts
