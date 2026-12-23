// SPDX-License-Identifier: GPL-2.0-or-later
// Living World v3 Universal Body Bridge:
//   Reader "body_v3"           - universal live affordances & state for ANY bot
//   Action "v3.set_posture"    - update BotAI archetype weights + econ profile + PLAYER_FLAGS_NO_XP_GAIN
//   Action "v3.travel"         - set/clear BotAI::set_manual_travel(map, x, y, z)
//   Action "v3.pvp_queue"      - queue for ANY eligible BG (1=AV, 2=WSG, 3=AB)
//   Action "v3.instance_launch"- autonomously launch a 5-bot run for ANY eligible Classic dungeon
//   Action "v3.market_quote"   - live AH quote (listings, units, min/median unit price, bot-owned)
//   Action "v3.market_bias"    - set dynamic AH pricing bias (-50..+50%) on BotAI

#include "AiSoulBodyV3.h"
#include "AiSoulAdapter.h"
#include "AiSoulBodyV3Core.h"

#include "AuctionHouseMgr.h"
#include "DB2Stores.h"
#include "World.h"
#include "Battleground.h"
#include "Errors.h"
#include "Group.h"
#include "Guild.h"
#include "GuildMgr.h"
#include "Item.h"
#include "ItemTemplate.h"
#include "Log.h"
#include "Map.h"
#include "ObjectAccessor.h"
#include "Player.h"
#include "WorldSession.h"

#ifdef AI_SOUL_BRIDGE_WITH_PLAYERBOT_V2
#include "Api/PlayerbotAPI.h"
#include "Bot/BotAI.h"
#include "Bot/BotArchetype.h"
#include "Bot/BotRegistry.h"
#include "DungeonFinderPlan.h"
#include "LfgBotFill.h"
#include "Services.h"
#include "Util/ConfigReader.h"
#endif

#include <rapidjson/document.h>
#include <rapidjson/stringbuffer.h>
#include <rapidjson/writer.h>

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <string>
#include <vector>

namespace AiSoul::BodyV3
{
namespace
{

using Doc = rapidjson::Document;
using Writer = rapidjson::Writer<rapidjson::StringBuffer>;

std::uint64_t U64(Doc const& d, char const* k, std::uint64_t def = 0)
{
    auto it = d.FindMember(k);
    if (it == d.MemberEnd()) return def;
    if (it->value.IsUint64()) return it->value.GetUint64();
    if (it->value.IsInt64() && it->value.GetInt64() >= 0) return static_cast<std::uint64_t>(it->value.GetInt64());
    return def;
}

std::int64_t I64(Doc const& d, char const* k, std::int64_t def = 0)
{
    auto it = d.FindMember(k);
    if (it == d.MemberEnd()) return def;
    if (it->value.IsInt64()) return it->value.GetInt64();
    if (it->value.IsUint64()) return static_cast<std::int64_t>(it->value.GetUint64());
    return def;
}

float F32(Doc const& d, char const* k, float def = 0.0f)
{
    auto it = d.FindMember(k);
    if (it == d.MemberEnd() || !it->value.IsNumber()) return def;
    return static_cast<float>(it->value.GetDouble());
}

bool Bool(Doc const& d, char const* k, bool def = false)
{
    auto it = d.FindMember(k);
    return (it != d.MemberEnd() && it->value.IsBool()) ? it->value.GetBool() : def;
}

Adapter::ActionOutcome Fail(char const* err)
{
    Adapter::ActionOutcome o;
    o.error = err;
    return o;
}

Adapter::ActionOutcome OkJson(rapidjson::StringBuffer const& buf)
{
    Adapter::ActionOutcome o;
    o.data_json.assign(buf.GetString(), buf.GetSize());
    return o;
}

static constexpr std::uint32_t kTrackedProfessions[] = {
    164, 165, 171, 182, 186, 197, 202, 333, 393, 129, 185, 356
};

ReaderResult ReadBodyV3(ReaderCall const& call)
{
    ReaderResult r;
    Player* p = call.body;
    if (!p)
    {
        r.ok = false;
        r.error = "body_offline";
        return r;
    }

    rapidjson::StringBuffer buf;
    Writer w(buf);
    w.StartObject();
    w.Key("observed_at_ms"); w.Uint64(Adapter::EpochMs());
    w.Key("guid");           w.Uint64(p->GetGUID().GetCounter());
    w.Key("name");           w.String(p->GetName().c_str());
    w.Key("level");          w.Uint(p->GetLevel());
    w.Key("class_id");       w.Uint(p->GetClass());
    w.Key("race_id");        w.Uint(p->GetRace());
    w.Key("team");           w.String(p->GetTeam() == ALLIANCE ? "alliance" : "horde");
    w.Key("xp");             w.Uint(p->GetXP());
    w.Key("xp_locked");      w.Bool(p->HasPlayerFlag(PLAYER_FLAGS_NO_XP_GAIN));
    w.Key("gold_copper");    w.Uint64(p->GetMoney());
    w.Key("map");            w.Uint(p->GetMapId());
    w.Key("zone");           w.Uint(p->GetZoneId());
    w.Key("area");           w.Uint(p->GetAreaId());
    w.Key("x");              w.Double(p->GetPositionX());
    w.Key("y");              w.Double(p->GetPositionY());
    w.Key("z");              w.Double(p->GetPositionZ());
    w.Key("alive");          w.Bool(p->IsAlive());
    w.Key("in_combat");      w.Bool(p->IsInCombat());
    std::uint32_t const maxHp = std::max<std::uint32_t>(1u, p->GetMaxHealth());
    std::uint32_t const maxMp = p->GetMaxPower(POWER_MANA);
    w.Key("hp_pct");         w.Uint(std::min<std::uint32_t>(100u, (p->GetHealth() * 100u) / maxHp));
    w.Key("mana_pct");       w.Uint(maxMp > 0 ? std::min<std::uint32_t>(100u, (p->GetPower(POWER_MANA) * 100u) / maxMp) : 100u);
    w.Key("in_bg");          w.Bool(p->InBattleground());
    w.Key("in_bg_queue");    w.Bool(p->InBattlegroundQueue());
    Map const* m = p->GetMap();
    w.Key("in_dungeon");     w.Bool(m && m->IsDungeon() && !m->IsRaid() && !m->IsBattlegroundOrArena());
    w.Key("in_raid");        w.Bool(m && m->IsRaid());
    w.Key("in_town");        w.Bool(p->HasPlayerFlag(PLAYER_FLAGS_RESTING));

    Group const* g = p->GetGroup();
    w.Key("grouped");        w.Bool(g != nullptr);
    w.Key("group_size");     w.Uint(g ? g->GetMembersCount() : 0u);
    w.Key("group_leader");   w.Uint64(g ? g->GetLeaderGUID().GetCounter() : 0ull);

    std::uint32_t const gid = p->GetGuildId();
    Guild const* guild = gid ? sGuildMgr->GetGuildById(gid) : nullptr;
    w.Key("guild_id");       w.Uint(gid);
    w.Key("guild_name");     w.String(guild ? guild->GetName().c_str() : "");

    w.Key("professions");
    w.StartArray();
    for (std::uint32_t sid : kTrackedProfessions)
    {
        if (p->HasSkill(sid))
        {
            w.StartObject();
            w.Key("skill_id"); w.Uint(sid);
            w.Key("value");    w.Uint(p->GetSkillValue(sid));
            w.Key("max");      w.Uint(p->GetMaxSkillValue(sid));
            w.EndObject();
        }
    }
    w.EndArray();

    w.Key("eligible_bgs");
    w.StartArray();
    if (BodyV3Core::ValidBgType(2, p->GetLevel())) { w.StartObject(); w.Key("bg_type"); w.Uint(2); w.Key("name"); w.String("Warsong Gulch"); w.EndObject(); }
    if (BodyV3Core::ValidBgType(3, p->GetLevel())) { w.StartObject(); w.Key("bg_type"); w.Uint(3); w.Key("name"); w.String("Arathi Basin");  w.EndObject(); }
    if (BodyV3Core::ValidBgType(1, p->GetLevel())) { w.StartObject(); w.Key("bg_type"); w.Uint(1); w.Key("name"); w.String("Alterac Valley"); w.EndObject(); }
    w.EndArray();

#ifdef AI_SOUL_BRIDGE_WITH_PLAYERBOT_V2
    if (Playerbot::Services::Initialized())
    {
        if (Playerbot::BotAI const* ai = Playerbot::Services::Registry().ai(p->GetGUID().GetCounter()))
        {
            Playerbot::BotArchetype const& arch = ai->archetype();
            w.Key("posture");
            w.StartObject();
            w.Key("archetype_id"); w.Uint(arch.archetype_id);
            w.Key("econ_profile"); w.Uint(static_cast<std::uint8_t>(arch.econ_profile));
            w.Key("solo");         w.Double(arch.activity_weights[0]);
            w.Key("group");        w.Double(arch.activity_weights[1]);
            w.Key("pvp");          w.Double(arch.activity_weights[2]);
            w.Key("profession");   w.Double(arch.activity_weights[3]);
            w.Key("social");       w.Double(arch.activity_weights[4]);
            w.EndObject();
        }

        w.Key("eligible_dungeons");
        w.StartArray();
        auto const& acts = Playerbot::Services::Config().lfg_bot_groups_activities();
        for (auto const& a : acts)
        {
            if (p->GetLevel() >= a.levelMin && p->GetLevel() <= a.levelMax)
            {
                auto const* info = Playerbot::V2::FinderDungeonFor(a.activity);
                MapEntry const* me = sMapStore.LookupEntry(a.map);
                char const* dname = info ? info->name : (me ? me->MapName[sWorld->GetDefaultDbcLocale()] : "Dungeon");
                w.StartObject();
                w.Key("activity"); w.Uint(a.activity);
                w.Key("map");      w.Uint(a.map);
                w.Key("size");     w.Uint(a.size);
                w.Key("is_raid");  w.Bool((a.size > 5) || (me && me->IsRaid()));
                w.Key("min_lvl");  w.Uint(a.levelMin);
                w.Key("max_lvl");  w.Uint(a.levelMax);
                w.Key("name");     w.String(dname ? dname : "Dungeon");
                w.EndObject();
            }
        }
        w.EndArray();
    }
#endif

#ifdef AI_SOUL_BRIDGE_WITH_PLAYERBOT_V2
    if (Playerbot::Services::Initialized())
    {
        if (Playerbot::BotAI const* bai = Playerbot::Services::Registry().ai(p->GetGUID().GetCounter()))
        {
            w.Key("combat");
            w.StartObject();
            w.Key("pve_kills");     w.Uint(bai->stat_pve_kills());
            w.Key("boss_kills");    w.Uint(bai->stat_boss_kills());
            w.Key("pvp_kills");     w.Uint(bai->stat_pvp_kills());
            w.Key("deaths");        w.Uint(bai->stat_deaths());
            w.Key("flee_saves");    w.Uint(bai->stat_flee_saves());
            w.Key("potions_used");     w.Uint(bai->stat_potions_used());
            w.Key("defensive_casts");  w.Uint(bai->stat_defensive_casts());
            w.Key("combat_streak");    w.Uint(bai->stat_combat_streak());
            w.Key("best_streak");      w.Uint(bai->stat_best_streak());
            w.EndObject();

            w.Key("tactics");
            w.StartObject();
            w.Key("risk_tolerance");       w.Uint(bai->tactics_risk_tolerance());
            w.Key("opener_aggression");    w.Uint(bai->tactics_opener_aggression());
            w.Key("flee_hp_pct");          w.Uint(bai->tactics_flee_hp_pct());
            w.Key("health_pot_pct");       w.Uint(bai->tactics_health_pot_pct());
            w.Key("mana_pot_pct");         w.Uint(bai->tactics_mana_pot_pct());
            w.Key("pull_recovery_pct");    w.Uint(bai->tactics_pull_recovery_pct());
            w.Key("skill_pace_bonus_pct"); w.Int(bai->tactics_skill_pace_bonus_pct());
            w.Key("target_focus");         w.Uint(bai->tactics_target_focus());
            w.Key("defensive_hp_pct");     w.Uint(bai->tactics_defensive_hp_pct());
            w.Key("pull_level_offset");    w.Int(bai->tactics_pull_level_offset());
            w.Key("avoid_packs");          w.Uint(bai->tactics_avoid_packs());
            w.EndObject();
        }
    }
#endif

    w.Key("nearby_players");
    w.StartArray();
    if (Map* curMap = p->GetMap())
    {
        unsigned count = 0;
        for (auto const& ref : curMap->GetPlayers())
        {
            Player const* other = ref.GetSource();
            if (!other || other == p || !other->IsInWorld()) continue;
            float const dist = p->GetExactDist(other);
            if (dist > 25.0f) continue;
            w.StartObject();
            w.Key("guid");   w.Uint64(other->GetGUID().GetCounter());
            w.Key("name");   w.String(other->GetName().c_str());
            w.Key("level");  w.Uint(other->GetLevel());
            w.Key("is_bot"); w.Bool(other->GetSession() && other->GetSession()->IsBot());
            w.Key("dist");   w.Double(std::round(dist * 10.0f) / 10.0f);
            w.EndObject();
            if (++count >= 12) break;
        }
    }
    w.EndArray();

    w.EndObject();
    r.json.assign(buf.GetString(), buf.GetSize());
    return r;
}

Adapter::ActionOutcome HandleSetPosture(std::string const& json)
{
    Doc d;
    if (d.Parse(json.c_str()).HasParseError() || !d.IsObject()) return Fail("invalid_json");
    std::uint64_t const guid = U64(d, "bot");
    Player* p = Adapter::Instance().FindPlayer(guid);
    if (!p || !p->GetSession() || !p->GetSession()->IsBot()) return Fail("bot_offline");

    BodyV3Core::PostureSpec spec;
    spec.activity_weights[0] = F32(d, "solo", 0.4f);
    spec.activity_weights[1] = F32(d, "group", 0.2f);
    spec.activity_weights[2] = F32(d, "pvp", 0.15f);
    spec.activity_weights[3] = F32(d, "profession", 0.15f);
    spec.activity_weights[4] = F32(d, "social", 0.1f);
    spec.econ_profile = static_cast<std::uint8_t>(U64(d, "econ_profile", 1));
    spec.target_session_minutes = static_cast<std::uint16_t>(U64(d, "target_session_minutes", 90));
    if (d.HasMember("xp_lock") && d["xp_lock"].IsBool())
    {
        spec.has_xp_lock = true;
        spec.xp_lock = d["xp_lock"].GetBool();
    }
    spec = BodyV3Core::SanitizePosture(spec);

    if (spec.has_xp_lock)
    {
        if (spec.xp_lock) p->SetPlayerFlag(PLAYER_FLAGS_NO_XP_GAIN);
        else              p->RemovePlayerFlag(PLAYER_FLAGS_NO_XP_GAIN);
    }

#ifdef AI_SOUL_BRIDGE_WITH_PLAYERBOT_V2
    if (Playerbot::Services::Initialized())
    {
        if (Playerbot::BotAI* ai = Playerbot::Services::Registry().ai(guid))
        {
            Playerbot::BotArchetype arch = ai->archetype();
            arch.activity_weights = spec.activity_weights;
            arch.econ_profile = static_cast<Playerbot::EconProfile>(spec.econ_profile);
            arch.target_session_minutes = spec.target_session_minutes;
            ai->set_archetype(arch);
        }
    }
#endif

    TC_LOG_INFO("server.worldserver", "[body_v3] set_posture bot={} lvl={} econ={} xp_locked={} w=({:.2f},{:.2f},{:.2f},{:.2f},{:.2f})",
                p->GetName(), p->GetLevel(), unsigned(spec.econ_profile), p->HasPlayerFlag(PLAYER_FLAGS_NO_XP_GAIN) ? 1 : 0,
                spec.activity_weights[0], spec.activity_weights[1], spec.activity_weights[2],
                spec.activity_weights[3], spec.activity_weights[4]);

    rapidjson::StringBuffer buf;
    Writer w(buf);
    w.StartObject();
    w.Key("ok");        w.Bool(true);
    w.Key("bot");       w.Uint64(guid);
    w.Key("xp_locked"); w.Bool(p->HasPlayerFlag(PLAYER_FLAGS_NO_XP_GAIN));
    w.Key("econ");      w.Uint(spec.econ_profile);
    w.EndObject();
    return OkJson(buf);
}

Adapter::ActionOutcome HandleTravel(std::string const& json)
{
    Doc d;
    if (d.Parse(json.c_str()).HasParseError() || !d.IsObject()) return Fail("invalid_json");
    std::uint64_t const guid = U64(d, "bot");
    Player* p = Adapter::Instance().FindPlayer(guid);
    if (!p || !p->GetSession() || !p->GetSession()->IsBot()) return Fail("bot_offline");
#ifdef AI_SOUL_BRIDGE_WITH_PLAYERBOT_V2
    if (!Playerbot::Services::Initialized()) return Fail("services_uninitialized");
    Playerbot::BotAI* ai = Playerbot::Services::Registry().ai(guid);
    if (!ai) return Fail("no_bot_ai");
    if (Bool(d, "clear", false))
        ai->clear_manual_travel();
    else
        ai->set_manual_travel(static_cast<std::uint32_t>(U64(d, "map", p->GetMapId())), F32(d, "x"), F32(d, "y"), F32(d, "z"));
#endif
    rapidjson::StringBuffer buf;
    Writer w(buf);
    w.StartObject();
    w.Key("ok");  w.Bool(true);
    w.Key("bot"); w.Uint64(guid);
    w.EndObject();
    return OkJson(buf);
}

Adapter::ActionOutcome HandlePvpQueue(std::string const& json)
{
    Doc d;
    if (d.Parse(json.c_str()).HasParseError() || !d.IsObject()) return Fail("invalid_json");
    std::uint64_t const guid = U64(d, "bot");
    std::uint16_t const bgType = static_cast<std::uint16_t>(U64(d, "bg_type", 2));
    Player* p = Adapter::Instance().FindPlayer(guid);
    if (!p || !p->GetSession() || !p->GetSession()->IsBot()) return Fail("bot_offline");
    if (!BodyV3Core::ValidBgType(bgType, p->GetLevel())) return Fail("level_ineligible_for_bg");
    if (p->InBattleground() || p->InBattlegroundQueue()) return Fail("already_in_bg_or_queue");
#ifdef AI_SOUL_BRIDGE_WITH_PLAYERBOT_V2
    Playerbot::Result const res = Playerbot::API(p).bg_queue(ObjectGuid::Empty, bgType);
    if (res != Playerbot::Result::Ok) return Fail("bg_queue_refused");
#endif
    TC_LOG_INFO("server.worldserver", "[body_v3] pvp_queue bot={} lvl={} bg_type={}", p->GetName(), p->GetLevel(), bgType);
    rapidjson::StringBuffer buf;
    Writer w(buf);
    w.StartObject();
    w.Key("ok");      w.Bool(true);
    w.Key("bot");     w.Uint64(guid);
    w.Key("bg_type"); w.Uint(bgType);
    w.EndObject();
    return OkJson(buf);
}

Adapter::ActionOutcome HandleInstanceLaunch(std::string const& json)
{
    Doc d;
    if (d.Parse(json.c_str()).HasParseError() || !d.IsObject()) return Fail("invalid_json");
    std::uint64_t const guid = U64(d, "bot");
    std::uint32_t const activity = static_cast<std::uint32_t>(U64(d, "activity", 0));
    Player* p = Adapter::Instance().FindPlayer(guid);
    if (!p || !p->GetSession() || !p->GetSession()->IsBot()) return Fail("bot_offline");
#ifdef AI_SOUL_BRIDGE_WITH_PLAYERBOT_V2
    std::string msg;
    if (!Playerbot::V2::DungeonFinderLaunchAutonomous(p, activity, msg))
    {
        Adapter::ActionOutcome o;
        o.error = msg;
        return o;
    }
    rapidjson::StringBuffer buf;
    Writer w(buf);
    w.StartObject();
    w.Key("ok");           w.Bool(true);
    w.Key("bot");          w.Uint64(guid);
    w.Key("dungeon_name"); w.String(msg.c_str());
    w.Key("active_runs");  w.Uint(Playerbot::V2::DungeonFinderActiveBotRuns());
    w.EndObject();
    return OkJson(buf);
#else
    return Fail("playerbot_v2_unavailable");
#endif
}

Adapter::ActionOutcome HandleMarketQuote(std::string const& json)
{
    Doc d;
    if (d.Parse(json.c_str()).HasParseError() || !d.IsObject()) return Fail("invalid_json");
    std::uint32_t const itemEntry = static_cast<std::uint32_t>(U64(d, "item_entry", 0));
    std::uint32_t const houseId = static_cast<std::uint32_t>(U64(d, "house_id", 7));

    AuctionHouseObject* aho = sAuctionMgr->GetAuctionsById(houseId);
    if (!aho) aho = sAuctionMgr->GetAuctionsById(2);
    if (!aho) return Fail("ah_unavailable");

    std::uint64_t listings = 0, totalUnits = 0, botListings = 0;
    std::vector<std::uint64_t> unitPrices;
    for (auto it = aho->GetAuctionsBegin(); it != aho->GetAuctionsEnd(); ++it)
    {
        AuctionPosting const& a = it->second;
        if (a.Items.empty()) continue;
        Item const* item = a.Items.front();
        if (!item) continue;
        if (itemEntry != 0 && item->GetEntry() != itemEntry) continue;
        ++listings;
        std::uint32_t const cnt = std::max<std::uint32_t>(1u, a.GetTotalItemCount());
        totalUnits += cnt;
        if (a.BuyoutOrUnitPrice > 0)
        {
            std::uint64_t const unit = a.IsCommodity() ? a.BuyoutOrUnitPrice : (a.BuyoutOrUnitPrice / cnt);
            unitPrices.push_back(unit);
        }
        if (Player const* owner = ObjectAccessor::FindConnectedPlayer(a.Owner))
            if (owner->GetSession() && owner->GetSession()->IsBot())
                ++botListings;
    }
    std::sort(unitPrices.begin(), unitPrices.end());
    std::uint64_t const minUnit = unitPrices.empty() ? 0 : unitPrices.front();
    std::uint64_t const medUnit = unitPrices.empty() ? 0 : unitPrices[unitPrices.size() / 2];

    rapidjson::StringBuffer buf;
    Writer w(buf);
    w.StartObject();
    w.Key("ok");           w.Bool(true);
    w.Key("house_id");     w.Uint(houseId);
    w.Key("item_entry");   w.Uint(itemEntry);
    w.Key("listings");     w.Uint64(listings);
    w.Key("total_units");  w.Uint64(totalUnits);
    w.Key("bot_listings"); w.Uint64(botListings);
    w.Key("min_unit");     w.Uint64(minUnit);
    w.Key("median_unit");  w.Uint64(medUnit);
    w.EndObject();
    return OkJson(buf);
}

Adapter::ActionOutcome HandleMarketBias(std::string const& json)
{
    Doc d;
    if (d.Parse(json.c_str()).HasParseError() || !d.IsObject()) return Fail("invalid_json");
    std::uint64_t const guid = U64(d, "bot");
    std::uint32_t const entry = static_cast<std::uint32_t>(U64(d, "item_entry", 0));
    std::int32_t const pct = static_cast<std::int32_t>(I64(d, "bias_pct", 0));
    // entry == 0 sets the bot-wide default pricing bias across all listed items.
#ifdef AI_SOUL_BRIDGE_WITH_PLAYERBOT_V2
    if (!Playerbot::Services::Initialized()) return Fail("services_uninitialized");
    Playerbot::BotAI* ai = Playerbot::Services::Registry().ai(guid);
    if (!ai) return Fail("no_bot_ai");
    ai->set_market_price_bias(entry, pct);
    TC_LOG_INFO("server.worldserver", "[body_v3] market_bias bot_guid={} entry={} bias_pct={}", guid, entry, std::clamp<std::int32_t>(pct, -50, 50));
#endif
    rapidjson::StringBuffer buf;
    Writer w(buf);
    w.StartObject();
    w.Key("ok");         w.Bool(true);
    w.Key("bot");        w.Uint64(guid);
    w.Key("item_entry"); w.Uint(entry);
    w.Key("bias_pct");   w.Int(std::clamp<std::int32_t>(pct, -50, 50));
    w.EndObject();
    return OkJson(buf);
}

} // namespace

Adapter::ActionOutcome HandleSetTactics(std::string const& json)
{
    Doc d;
    if (d.Parse(json.c_str()).HasParseError() || !d.IsObject()) return Fail("invalid_json");
    std::uint64_t const guid = U64(d, "bot");
    if (guid == 0) return Fail("missing_bot");
#ifdef AI_SOUL_BRIDGE_WITH_PLAYERBOT_V2
    if (!Playerbot::Services::Initialized()) return Fail("services_uninitialized");
    Playerbot::BotAI* ai = Playerbot::Services::Registry().ai(guid);
    if (!ai) return Fail("no_bot_ai");
    BodyV3Core::TacticsSpec spec;
    spec.risk_tolerance       = static_cast<std::uint8_t>(U64(d, "risk_tolerance", ai->tactics_risk_tolerance()));
    spec.opener_aggression    = static_cast<std::uint8_t>(U64(d, "opener_aggression", ai->tactics_opener_aggression()));
    spec.flee_hp_pct          = static_cast<std::uint8_t>(U64(d, "flee_hp_pct", ai->tactics_flee_hp_pct()));
    spec.health_pot_pct       = static_cast<std::uint8_t>(U64(d, "health_pot_pct", ai->tactics_health_pot_pct()));
    spec.mana_pot_pct         = static_cast<std::uint8_t>(U64(d, "mana_pot_pct", ai->tactics_mana_pot_pct()));
    spec.pull_recovery_pct    = static_cast<std::uint8_t>(U64(d, "pull_recovery_pct", ai->tactics_pull_recovery_pct()));
    spec.skill_pace_bonus_pct = static_cast<std::int8_t>(std::clamp<std::int64_t>(I64(d, "skill_pace_bonus_pct", ai->tactics_skill_pace_bonus_pct()), -12, 12));
    spec.target_focus         = static_cast<std::uint8_t>(U64(d, "target_focus", ai->tactics_target_focus()));
    spec.defensive_hp_pct     = static_cast<std::uint8_t>(U64(d, "defensive_hp_pct", ai->tactics_defensive_hp_pct()));
    spec.pull_level_offset    = static_cast<std::int8_t>(std::clamp<std::int64_t>(I64(d, "pull_level_offset", ai->tactics_pull_level_offset()), -3, 2));
    spec.avoid_packs          = static_cast<std::uint8_t>(U64(d, "avoid_packs", ai->tactics_avoid_packs()));
    spec = BodyV3Core::SanitizeTactics(spec);
    ai->set_tactics(spec.risk_tolerance, spec.opener_aggression, spec.flee_hp_pct, spec.health_pot_pct,
                    spec.mana_pot_pct, spec.pull_recovery_pct, spec.skill_pace_bonus_pct,
                    spec.target_focus, spec.defensive_hp_pct, spec.pull_level_offset, spec.avoid_packs);
    rapidjson::StringBuffer buf;
    Writer w(buf);
    w.StartObject();
    w.Key("ok");                   w.Bool(true);
    w.Key("bot");                  w.Uint64(guid);
    w.Key("risk_tolerance");       w.Uint(spec.risk_tolerance);
    w.Key("opener_aggression");    w.Uint(spec.opener_aggression);
    w.Key("flee_hp_pct");          w.Uint(spec.flee_hp_pct);
    w.Key("health_pot_pct");       w.Uint(spec.health_pot_pct);
    w.Key("mana_pot_pct");         w.Uint(spec.mana_pot_pct);
    w.Key("pull_recovery_pct");    w.Uint(spec.pull_recovery_pct);
    w.Key("skill_pace_bonus_pct"); w.Int(spec.skill_pace_bonus_pct);
    w.Key("target_focus");         w.Uint(spec.target_focus);
    w.Key("defensive_hp_pct");     w.Uint(spec.defensive_hp_pct);
    w.Key("pull_level_offset");    w.Int(spec.pull_level_offset);
    w.Key("avoid_packs");          w.Uint(spec.avoid_packs);
    w.EndObject();
    return OkJson(buf);
#else
    return Fail("playerbot_v2_unavailable");
#endif
}

void Register(Adapter& adapter)
{
    adapter.Protocol().RegisterReader("body_v3", &ReadBodyV3);
    adapter.RegisterAction("v3.set_posture",     &HandleSetPosture);
    adapter.RegisterAction("v3.set_tactics",     &HandleSetTactics);
    adapter.RegisterAction("v3.travel",          &HandleTravel);
    adapter.RegisterAction("v3.pvp_queue",       &HandlePvpQueue);
    adapter.RegisterAction("v3.instance_launch", &HandleInstanceLaunch);
    adapter.RegisterAction("v3.market_quote",    &HandleMarketQuote);
    adapter.RegisterAction("v3.market_bias",     &HandleMarketBias);
    TC_LOG_INFO("server.worldserver", "[body_v3] registered universal reader body_v3 and 7 v3 motor verbs");
}

} // namespace AiSoul::BodyV3
