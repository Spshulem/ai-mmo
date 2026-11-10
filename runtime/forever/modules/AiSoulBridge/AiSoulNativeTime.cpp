// SPDX-License-Identifier: GPL-2.0-or-later
// See AiSoulNativeTime.h. Ported from runtime/native/AiMmoNativeTimeNative.h,
// AiMmoNativeTimeLua.h, AiMmoNativeMeleeImpactNative.h and
// lua/scripts/13_native_time.lua.

#include "AiSoulNativeTime.h"
#include "AiSoulAdapter.h"
#include "AiSoulCoordination.h"

#include "Errors.h" // Required before rapidjson in TrinityCore (RAPIDJSON_ASSERT -> WPAssert)
#include "Log.h"
#include "Map.h"
#include "MoveSpline.h"
#include "Player.h"
#include "Timer.h"
#include "Unit.h"
#include "WorldSession.h"

#ifdef AI_SOUL_BRIDGE_WITH_PLAYERBOT_V2
#include "Bot/BotRegistry.h"
#include "Fleet/OwnerRegistry.h"
#include "Services.h"
#endif

#include <rapidjson/stringbuffer.h>
#include <rapidjson/writer.h>

#include <array>
#include <chrono>
#include <cmath>
#include <mutex>
#include <unordered_map>

#ifdef AI_SOUL_BRIDGE_WITH_PLAYERBOT_V2
namespace Playerbot
{
// Defined by runtime/forever/patches/0004-playerbot-v2-soul-coordination-time.patch:
// called for each bot on the world-thread pass after its snapshot build.
void AiMmoSetBotTickHook(void (*hook)(Player* bot));
}
#endif

namespace AiSoul::NativeTime
{

namespace
{

using Writer = rapidjson::Writer<rapidjson::StringBuffer>;

constexpr std::uint64_t kExportMs = 1000;
constexpr std::size_t kBodiesPerExport = 4;  // 13_native_time.lua: four bodies per second

std::array<std::vector<Contributor>, 5> g_stages;

struct Clock
{
    std::uint32_t gameMs = 0;
};
std::mutex g_clockMutex;
std::unordered_map<std::uint64_t, Clock> g_clocks;
std::size_t g_cursor = 0;

bool Eligible(Player* p)
{
    return p && Adapter::Instance().InCohort(p->GetGUID().GetCounter());
}

bool V2Bot(Player const* p)
{
#ifdef AI_SOUL_BRIDGE_WITH_PLAYERBOT_V2
    return p && p->GetSession() && p->GetSession()->IsBot() && Playerbot::Services::Initialized() &&
        Playerbot::Services::Registry().ai(p->GetGUID().GetCounter()) != nullptr;
#else
    (void)p;
    return false;
#endif
}

/** mod-playerbots HasRealPlayerMaster: on PlayerbotV2 a companion bound to a player's account. */
bool HasRealPlayerMaster(Player const* p)
{
#ifdef AI_SOUL_BRIDGE_WITH_PLAYERBOT_V2
    return Playerbot::Services::Owners().GetOwner(p->GetGUID().GetCounter()).account_id != 0;
#else
    (void)p;
    return false;
#endif
}

std::uint32_t PhaseIdOf(WorldObject const* o)
{
    auto const& phases = o->GetPhaseShift().GetPhases();
    return phases.empty() ? 0u : static_cast<std::uint32_t>(phases.begin()->Id);
}

/** AiMmoNativeTime::Capture. */
Sample Capture(Player* p)
{
    if (!p || !Eligible(p))
        return {};
    Sample s;
    s.boot = Adapter::Instance().BootId();
    s.body = static_cast<std::uint32_t>(p->GetGUID().GetCounter());
    s.generation = Adapter::NativeGenerationOf(p);
    s.wall = Adapter::EpochMs();
    s.steady = SteadyMs();
    s.online = V2Bot(p) && p->IsInWorld() && !p->GetSession()->isLogingOut() && !p->IsDuringRemoveFromWorld();
    // Physical availability, independent of model budget and consent. This
    // observer never grants either. Combat flags alone contribute no activity.
    s.eligible = s.online && p->IsAlive() && p->GetMap() && !HasRealPlayerMaster(p) &&
        !p->IsBeingTeleported() && !p->IsInFlight() && !p->GetTransport() && !p->GetTradeData();
    s.map = p->GetMapId();
    s.phase = PhaseIdOf(p);
    s.x = p->GetPositionX(); s.y = p->GetPositionY(); s.z = p->GetPositionZ();
    for (std::size_t stage = 0; stage < 4; ++stage)
        for (Contributor const& c : g_stages[stage])
            c(p, s);
    if (s.eligible && s.lease.empty() && !p->IsInCombat() && !p->GetGroup() && !p->InBattleground() && !p->duel)
    {
        for (Contributor const& c : g_stages[static_cast<std::size_t>(Stage::SoloNavigation)])
            c(p, s);
        if (!s.lease.empty() && !s.casting && p->movespline)
        {
            s.motion = p->movespline->GetId();
            s.progress = static_cast<std::uint64_t>(std::max<int32>(0, p->movespline->timePassed()));
            s.moving = true;
            s.distance = std::sqrt(std::pow(s.x - s.dx, 2) + std::pow(s.y - s.dy, 2) + std::pow(s.z - s.dz, 2));
        }
    }
    return s;
}

/** AiMmoNativeTime::Pulse from PlayerbotAI::UpdateAI: the bot's own update, its own elapsed. */
void OnBotTick(Player* p)
{
    if (!p || !Adapter::Instance().Enabled() || !Eligible(p))
        return;
    std::uint32_t const game = getMSTime();
    std::uint32_t elapsed = 0;
    {
        std::lock_guard<std::mutex> lock(g_clockMutex);
        Clock& c = g_clocks[p->GetGUID().GetCounter()];
        elapsed = c.gameMs ? getMSTimeDiff(c.gameMs, game) : 0;
        c.gameMs = game ? game : 1;
    }
    Sample const sample = Capture(p);
    if (sample.body)
        Observe(sample, elapsed);
}

/** ReadSoulNativeTime rows (native-update-intervals-v5). */
std::string Rows(Player* p, bool& ok)
{
    ok = V2Bot(p) && Eligible(p);
    rapidjson::StringBuffer buf;
    Writer w(buf);
    w.StartArray();
    if (ok)
    {
        std::string const boot = Adapter::Instance().BootId();
        for (Bucket const& r : Read(static_cast<std::uint32_t>(p->GetGUID().GetCounter()), boot, Adapter::NativeGenerationOf(p)))
        {
            auto num = [&](char const* k, std::uint64_t v) { w.Key(k); w.Uint64(v); };
            auto text = [&](char const* k, std::string const& v) { w.Key(k); w.String(v.c_str(), static_cast<rapidjson::SizeType>(v.size())); };
            w.StartObject();
            text("format", "native-update-intervals-v5");
            text("boot_id", r.boot);
            num("character_guid", r.body);
            num("native_generation", r.generation);
            num("start_ms", r.start);
            num("end_ms", r.start + Minute);
            num("online_ms", r.online);
            num("eligible_ms", r.eligible);
            num("productive_navigation_ms", r.productive);
            num("discarded_samples", r.discarded);
            num("productive_casting_ms", r.casting);
            num("productive_duel_casting_ms", r.duelCasting);
            num("productive_quest_casting_ms", r.questCasting);
            num("productive_melee_ms", r.melee);
            num("productive_duel_melee_ms", r.duelMelee);
            num("productive_follow_navigation_ms", r.follow);
            w.Key("actions");
            w.StartArray();
            for (Action const& a : r.actions)
            {
                w.StartObject();
                text("adapter", a.adapter);
                num("target_id", a.target);
                if (a.kind == "follow_navigation")
                {
                    text("decision_id", a.decision);
                    text("snapshot", a.snapshot);
                    num("observed_at_ms", a.observed);
                    num("dispatched_at_ms", a.dispatched);
                    num("peer_native_generation", a.peerGeneration);
                }
                else
                    text("lease_id", a.lease);
                text("kind", a.kind);
                if (a.kind == "duel_cast" || a.kind == "duel_melee")
                {
                    text("pair_id", a.pair);
                    text("peer_lease_id", a.peerLease);
                    num("peer_native_generation", a.peerGeneration);
                }
                if (a.kind == "quest_cast" || a.kind == "quest_melee" || a.kind == "duel_melee")
                    text("execution_target_guid", std::to_string(a.enemy));  // can exceed JSON's safe integer range
                num("expires_at_ms", a.expires);
                num("from_ms", a.from);
                num("to_ms", a.to);
                num("milliseconds", a.milliseconds);
                w.EndObject();
            }
            w.EndArray();
            w.EndObject();
        }
    }
    w.EndArray();
    return std::string(buf.GetString(), buf.GetSize());
}

ReaderResult ReadNativeTime(ReaderCall const& call)
{
    ReaderResult r;
    bool ok = false;
    std::string const rows = Rows(call.body, ok);
    if (!ok)
    {
        r.ok = false;
        r.error = call.body ? "not_scoped" : "actor_unavailable";
        return r;
    }
    r.json = "{\"observed_at_ms\":" + std::to_string(call.now_ms) + ",\"rows\":" + rows + "}";
    return r;
}

/** 13_native_time.lua's export: four cohort bodies per second, every completed bucket. */
void Export(std::uint64_t now)
{
    static std::uint64_t next = 0;
    if (now < next)
        return;
    next = now + kExportMs;
    std::vector<std::uint64_t> const cohort = Adapter::Instance().CohortGuids();
    if (cohort.empty())
        return;
    for (std::size_t i = 0; i < std::min(kBodiesPerExport, cohort.size()); ++i)
    {
        g_cursor = (g_cursor + 1) % cohort.size();
        Player* p = Adapter::Instance().FindPlayer(cohort[g_cursor]);
        if (!p || !p->IsInWorld())
            continue;
        bool ok = false;
        std::string const rows = Rows(p, ok);
        if (!ok || rows == "[]")
            continue;
        Adapter::Instance().EmitEvent("{\"kind\":\"native.time\",\"player\":" + Adapter::PlayerRefJson(p) + ",\"rows\":" + rows + "}");
    }
}

} // namespace

void RegisterContributor(Stage stage, Contributor contributor)
{
    g_stages[static_cast<std::size_t>(stage)].push_back(std::move(contributor));
}

std::uint64_t SteadyMs()
{
    return static_cast<std::uint64_t>(std::chrono::duration_cast<std::chrono::milliseconds>(
        std::chrono::steady_clock::now().time_since_epoch()).count());
}

std::optional<MeleeImpactToken> BeforeMeleeDamage(Unit* attacker, Unit* victim, bool weaponHit)
{
    Player* p = attacker ? attacker->ToPlayer() : nullptr;
    if (!p || !victim || !weaponHit || !victim->IsAlive() || p->GetVictim() != victim || !Eligible(p))
        return std::nullopt;
    auto scope = MeleeScope(static_cast<std::uint32_t>(p->GetGUID().GetCounter()), Adapter::NativeGenerationOf(p),
                            Coordination::GuidToken(victim), Adapter::EpochMs());
    if (!scope)
        return std::nullopt;
    return MeleeImpactToken{ *scope, static_cast<std::uint32_t>(victim->GetHealth()) };
}

void AfterMeleeDamage(MeleeImpactToken const& token, Unit* attacker, Unit* victim)
{
    Player* p = attacker ? attacker->ToPlayer() : nullptr;
    if (!p || !victim || p->GetGUID().GetCounter() != token.scope.body ||
        Adapter::NativeGenerationOf(p) != token.scope.generation || Coordination::GuidToken(victim) != token.scope.enemy ||
        victim->GetHealth() >= token.before)
        return;
    RecordMeleeImpact(token.scope, Adapter::EpochMs(), SteadyMs(), token.before - static_cast<std::uint32_t>(victim->GetHealth()));
}

void Register(Adapter& adapter)
{
    adapter.Protocol().RegisterReader("native_time", &ReadNativeTime);
    adapter.RegisterTick(&Export);
#ifdef AI_SOUL_BRIDGE_WITH_PLAYERBOT_V2
    Playerbot::AiMmoSetBotTickHook(&OnBotTick);
#endif
}

} // namespace AiSoul::NativeTime
