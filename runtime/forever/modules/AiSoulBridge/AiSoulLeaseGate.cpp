// SPDX-License-Identifier: GPL-2.0-or-later

#include "AiSoulLeaseGate.h"
#include "AiSoulAdapter.h"
#include "AiSoulBridge.h"
#include "AiSoulRecoveryCore.h"

#include "Battleground.h"
#include "Errors.h" // Required before rapidjson in TrinityCore (RAPIDJSON_ASSERT -> WPAssert)
#include "Log.h"
#include "ObjectAccessor.h"
#include "Player.h"
#include "UpdateTime.h"
#include "WorldSession.h"

#ifdef AI_SOUL_BRIDGE_WITH_PLAYERBOT_V2
#include "Bot/BotAI.h"
#include "Bot/BotRegistry.h"
#include "Bot/SoulLease.h"
#include "Services.h"
#endif

#include <rapidjson/document.h>

#include <vector>

namespace AiSoul
{

#ifdef AI_SOUL_BRIDGE_WITH_PLAYERBOT_V2
namespace PL = Playerbot::SoulLease;
static_assert(SoulClass::kQuest == PL::kQuest && SoulClass::kGrind == PL::kGrind && SoulClass::kLoot == PL::kLoot &&
              SoulClass::kGather == PL::kGather && SoulClass::kErrand == PL::kErrand && SoulClass::kSocial == PL::kSocial &&
              SoulClass::kQueue == PL::kQueue && SoulClass::kRecovery == PL::kRecovery && SoulClass::kTravel == PL::kTravel &&
              SoulClass::kOwnerCatchUp == PL::kOwnerCatchUp && SoulClass::kWander == PL::kWander && SoulClass::kMotor == PL::kMotor &&
              SoulClass::kAll == PL::kAllClasses && SoulClass::kLeaseDefault == PL::kLeaseDefault &&
              SoulClass::kFenceDefault == PL::kFenceDefault,
              "AiSoul::SoulClass must mirror Playerbot::SoulLease::Class");
#endif

namespace
{

constexpr std::uint64_t kFenceSweepMs = 2000;

SoulFamilyConfig g_config;
Recovery::WorldTickWindow g_ticks;
std::uint64_t g_nextFenceSweepMs = 0;
std::unordered_set<std::uint64_t> g_fenced;   // bots whose fence this module set
std::vector<std::function<std::uint32_t(Player*)>> g_fenceClasses;   // RegisterFenceClasses

struct NamedClass { std::uint32_t bit; char const* name; };
constexpr NamedClass kNames[] = {
    { SoulClass::kQuest, "quest" },   { SoulClass::kGrind, "grind" },     { SoulClass::kLoot, "loot" },
    { SoulClass::kGather, "gather" }, { SoulClass::kErrand, "errand" },   { SoulClass::kSocial, "social" },
    { SoulClass::kQueue, "queue" },   { SoulClass::kRecovery, "recovery" }, { SoulClass::kTravel, "travel" },
    { SoulClass::kOwnerCatchUp, "owner_catch_up" }, { SoulClass::kWander, "wander" }, { SoulClass::kMotor, "motor" },
};

#ifdef AI_SOUL_BRIDGE_WITH_PLAYERBOT_V2
Playerbot::BotAI* AiOf(std::uint64_t guidLow)
{
    if (!guidLow || !Playerbot::Services::Initialized())
        return nullptr;
    return Playerbot::Services::Registry().ai(guidLow);
}

// 3.3.5 13_continuous_quest_execution.lua disable(): never fence a body PvP owns (queued or in a battleground).
bool PvpProtected(Player const* p)
{
    return p->InBattleground() || p->InBattlegroundQueue();
}

void SweepFence()
{
    if (!Playerbot::Services::Initialized())
        return;
    std::vector<std::uint64_t> bots;
    Playerbot::Services::Registry().for_each([&](Playerbot::BotId id, auto const&) { bots.push_back(id); });
    std::unordered_set<std::uint64_t> fenced;
    for (std::uint64_t id : bots)
    {
        Playerbot::BotAI* ai = AiOf(id);
        if (!ai)
            continue;
        Player* p = Adapter::Instance().FindPlayer(id);
        bool const want = g_config.fence_enabled && p && Bridge::Instance().IsSoulBot(id) && !PvpProtected(p);
        std::uint32_t extra = 0;
        if (p && !PvpProtected(p))
            for (auto const& classes : g_fenceClasses)
                extra |= classes(p);
        std::uint32_t const mask = ((want ? g_config.fence_mask : 0u) | extra) & ~SoulClass::kMotor;
        if (mask)
        {
            if (ai->soul_lease().fence() != mask)
                ai->soul_lease().set_fence(mask);
            fenced.insert(id);
        }
        else if (g_fenced.count(id) && ai->soul_lease().fence())
            ai->soul_lease().clear_fence();
    }
    g_fenced.swap(fenced);
}
#endif

} // namespace

std::uint32_t SoulClass::FromName(std::string const& name)
{
    for (NamedClass const& c : kNames)
        if (name == c.name)
            return c.bit;
    return 0;
}

std::string SoulClass::Names(std::uint32_t mask)
{
    std::string out;
    for (NamedClass const& c : kNames)
        if (mask & c.bit)
        {
            if (!out.empty())
                out += ',';
            out += c.name;
        }
    return out;
}

bool SoulHoldsAvailable()
{
#ifdef AI_SOUL_BRIDGE_WITH_PLAYERBOT_V2
    return true;
#else
    return false;
#endif
}

std::string AcquireSoulHold(Player* body, std::string const& holder, std::string const& reason, std::uint32_t mask)
{
#ifdef AI_SOUL_BRIDGE_WITH_PLAYERBOT_V2
    if (!body || !body->GetSession() || !body->GetSession()->IsBot())
        return "no_bot_ai";
    Playerbot::BotAI* ai = AiOf(body->GetGUID().GetCounter());
    if (!ai)
        return "no_bot_ai";
    PL::AcquireResult const r = ai->soul_lease().acquire(holder, reason, mask, Adapter::EpochMs());
    if (r == PL::AcquireResult::Acquired || r == PL::AcquireResult::AlreadyHeld)
    {
        TC_LOG_DEBUG("server.worldserver", "[ai-soul-lease] {} held by {} ({}) classes={}", body->GetName(), holder, reason,
                     SoulClass::Names(mask));
        return {};
    }
    return PL::AcquireResultName(r);
#else
    (void)body; (void)holder; (void)reason; (void)mask;
    return "no_bot_ai";
#endif
}

void ReleaseSoulHold(std::uint64_t guidLow, std::string const& holder)
{
#ifdef AI_SOUL_BRIDGE_WITH_PLAYERBOT_V2
    if (Playerbot::BotAI* ai = AiOf(guidLow))
        ai->soul_lease().release(holder);
#else
    (void)guidLow; (void)holder;
#endif
}

std::optional<SoulHoldInfo> QuerySoulHold(std::uint64_t guidLow)
{
#ifdef AI_SOUL_BRIDGE_WITH_PLAYERBOT_V2
    if (Playerbot::BotAI* ai = AiOf(guidLow))
        if (std::optional<PL::Hold> h = ai->soul_lease().query())
            return SoulHoldInfo{ h->holder, h->reason, h->mask, h->since_ms };
#else
    (void)guidLow;
#endif
    return std::nullopt;
}

std::uint32_t SoulSuppressed(std::uint64_t guidLow)
{
#ifdef AI_SOUL_BRIDGE_WITH_PLAYERBOT_V2
    if (Playerbot::BotAI* ai = AiOf(guidLow))
        return ai->soul_lease().suppressed();
#else
    (void)guidLow;
#endif
    return 0;
}

bool SoulHeldByOther(std::uint64_t guidLow, std::string const& holder)
{
    std::optional<SoulHoldInfo> const h = QuerySoulHold(guidLow);
    return h && (holder.empty() || h->holder != holder);
}

std::optional<AdmitResult> SoulHeldLease::TakeHold(LeaseCall const& call, std::uint32_t mask)
{
    std::string const denied = AcquireSoulHold(call.body, *call.lease_id, *call.adapter, mask);
    if (!denied.empty())
    {
        AdmitResult r;
        r.admitted = false;
        r.native_reason = denied;
        return r;
    }
    holdGuid_ = call.guid;
    holdId_ = *call.lease_id;
    return std::nullopt;
}

void SoulHeldLease::DropHold()
{
    if (!holdId_.empty())
        ReleaseSoulHold(holdGuid_, holdId_);
    holdId_.clear();
    holdGuid_ = 0;
}

std::optional<LeaseOutcome> SoulHeldLease::Terminal(std::string phase, std::string reason, std::string receiptJson)
{
    DropHold();
    return LeaseOutcome{ std::move(phase), true, std::move(reason), std::move(receiptJson) };
}

void RegisterFenceClasses(std::function<std::uint32_t(Player* body)> classes)
{
    g_fenceClasses.push_back(std::move(classes));
}

SoulFamilyConfig const& FamilyConfig()
{
    return g_config;
}

void ConfigureSoulFamilies(std::string const& configJson)
{
    rapidjson::Document a;
    if (a.Parse(configJson.c_str()).HasParseError() || !a.IsObject())
        return;
    SoulFamilyConfig next;
    if (auto f = a.FindMember("soul_fence"); f != a.MemberEnd() && f->value.IsObject())
    {
        if (auto e = f->value.FindMember("enabled"); e != f->value.MemberEnd() && e->value.IsBool())
            next.fence_enabled = e->value.GetBool();
        if (auto c = f->value.FindMember("classes"); c != f->value.MemberEnd() && c->value.IsArray())
        {
            std::uint32_t mask = 0;
            for (auto const& name : c->value.GetArray())
                if (name.IsString())
                    mask |= SoulClass::FromName(name.GetString());
            next.fence_mask = mask & ~SoulClass::kMotor;
        }
    }
    if (auto x = a.FindMember("soul_execution"); x != a.MemberEnd() && x->value.IsObject())
    {
        rapidjson::Value const& v = x->value;
        if (auto e = v.FindMember("enabled"); e != v.MemberEnd() && e->value.IsBool())
            next.execution = e->value.GetBool();
        if (auto e = v.FindMember("party_departure"); e != v.MemberEnd() && e->value.IsBool())
            next.party_departure = e->value.GetBool();
        if (auto g = v.FindMember("party_departure_guids"); g != v.MemberEnd() && g->value.IsArray())
            for (auto const& guid : g->value.GetArray())
                if (guid.IsUint64() && guid.GetUint64() > 0 && next.party_departure_guids.size() < 100)
                    next.party_departure_guids.insert(guid.GetUint64());
    }
    bool const changed = next.fence_enabled != g_config.fence_enabled || next.fence_mask != g_config.fence_mask ||
                         next.execution != g_config.execution || next.party_departure != g_config.party_departure ||
                         next.party_departure_guids != g_config.party_departure_guids;
    g_config = std::move(next);
    g_nextFenceSweepMs = 0;
    if (changed)
        TC_LOG_INFO("server.worldserver", "[ai-soul-lease] fence={} ({}) execution={} party_departure={} ({} bodies)",
                    g_config.fence_enabled ? "on" : "off", SoulClass::Names(g_config.fence_mask), g_config.execution ? "on" : "off",
                    g_config.party_departure ? "on" : "off", g_config.party_departure_guids.size());
}

void TickSoulFamilies(std::uint64_t nowMs)
{
    g_ticks.Add(sWorldUpdateTime.GetLastUpdateTime());
#ifdef AI_SOUL_BRIDGE_WITH_PLAYERBOT_V2
    if (nowMs >= g_nextFenceSweepMs)
    {
        g_nextFenceSweepMs = nowMs + kFenceSweepMs;
        SweepFence();
    }
#endif
    TickPartyAbsence(nowMs);
}

bool WorldLoadReady()
{
    return g_ticks.LoadReady();
}

} // namespace AiSoul
