// SPDX-License-Identifier: GPL-2.0-or-later

#include "AiSoulChat.h"
#include "AiSoulAdapter.h"
#include "AiSoulBridge.h"
#include "AiSoulHttpClient.h"

#include "CellImpl.h"
#include "Channel.h"
#include "Errors.h" // Required before rapidjson in TrinityCore (RAPIDJSON_ASSERT -> WPAssert)
#include "GridNotifiersImpl.h"
#include "Group.h"
#include "Log.h"
#include "Map.h"
#include "ObjectAccessor.h"
#include "PhaseShift.h"
#include "Player.h"
#include "SharedDefines.h"
#include "SocialMgr.h"
#include "WorldSession.h"

#ifdef AI_SOUL_BRIDGE_WITH_PLAYERBOT_V2
#include "Api/PlayerbotAPI.h"
#include "Bot/BotCommandParser.h"
#include "Bot/BotRegistry.h"
#include "Services.h"
#endif

#include <rapidjson/document.h>

#include <algorithm>
#include <cstdlib>
#include <list>
#include <unordered_set>

namespace AiSoul::Chat
{

namespace
{

constexpr std::uint32_t kGeneralChannelId = 1;   // ChatChannels General
constexpr std::uint32_t kDuelSpell        = 7266; // Duel (DuelHandler SPELL_DUEL; PlayerbotV2 AmbientRules)
constexpr float         kSelectRange      = 25.0f;
constexpr float         kDuelRange        = 15.0f;
constexpr std::size_t   kPeerMax          = 16;
constexpr std::size_t   kAudiencePeersMax = 64;

ChatCore::LedgerBook& Ledgers()
{
    static ChatCore::LedgerBook book;
    return book;
}

bool IsBotSession(Player const* p)
{
    return p && p->GetSession() && p->GetSession()->IsBot();
}

// A bot body PlayerbotV2 drives (3.3.5: GET_PLAYERBOT_AI && !IsRealPlayer).
bool IsDrivenBot(Player const* p)
{
    if (!IsBotSession(p))
        return false;
#ifdef AI_SOUL_BRIDGE_WITH_PLAYERBOT_V2
    return Playerbot::Services::Initialized() && Playerbot::Services::Registry().has(p->GetGUID().GetCounter());
#else
    return true;
#endif
}

std::uint32_t PhaseOf(WorldObject const* o)
{
    auto const& phases = o->GetPhaseShift().GetPhases();
    return phases.empty() ? 0u : static_cast<std::uint32_t>(phases.begin()->Id);
}

// chat_context phase_mask: the lowest phase id, 1 when unphased (3.3.5's default phase mask).
std::uint32_t ContextPhase(WorldObject const* o)
{
    std::uint32_t const phase = PhaseOf(o);
    return phase ? phase : 1u;
}

std::optional<double> Distance(Player const* a, Player const* b)
{
    if (!a || !b || !a->IsInWorld() || !b->IsInWorld() || !a->IsInMap(b))
        return std::nullopt;
    return static_cast<double>(a->GetDistance(b));
}

bool Ignores(Player* who, Player const* other)
{
    PlayerSocial* social = who ? who->GetSocial() : nullptr;
    return social && social->HasIgnore(other->GetGUID(), other->GetSession() ? other->GetSession()->GetAccountGUID() : ObjectGuid::Empty);
}

bool CanSpeak(Player const* p)
{
    return p && p->GetSession() && p->GetSession()->CanSpeak();
}

Channel* JoinedGeneral(Player const* p)
{
    for (Channel* c : p->GetJoinedChannels())
        if (c && c->GetChannelId() == kGeneralChannelId)
            return c;
    return nullptr;
}

std::uint64_t SelectedPlayer(Player const* p)
{
    ObjectGuid const target = p->GetTarget();
    return target.IsPlayer() ? target.GetCounter() : 0;
}

Player* Find(std::uint64_t guid)
{
    return Adapter::Instance().FindPlayer(guid);
}

// ---------- JSON params -----------------------------------------------------

struct Params
{
    rapidjson::Document doc;
    explicit Params(std::string const* json)
    {
        doc.Parse(json ? json->c_str() : "{}");
        if (doc.HasParseError() || !doc.IsObject())
            doc.SetObject();
    }
    std::uint64_t Guid(char const* key) const
    {
        auto it = doc.FindMember(key);
        return (it != doc.MemberEnd() && it->value.IsUint64()) ? it->value.GetUint64() : 0;
    }
    std::string Str(char const* key) const
    {
        auto it = doc.FindMember(key);
        return (it != doc.MemberEnd() && it->value.IsString()) ? std::string(it->value.GetString()) : std::string{};
    }
    std::optional<double> Num(char const* key) const
    {
        auto it = doc.FindMember(key);
        return (it != doc.MemberEnd() && it->value.IsNumber()) ? std::optional<double>(it->value.GetDouble()) : std::nullopt;
    }
};

std::string GuidArray(std::vector<std::uint64_t> const& guids)
{
    std::string s = "[";
    for (std::size_t i = 0; i < guids.size(); ++i)
    {
        if (i)
            s += ',';
        s += std::to_string(guids[i]);
    }
    return s + "]";
}

// ---------- facts ------------------------------------------------------------

ChatCore::AuthorityFacts AuthorityFactsOf(Player* peer, Player* body)
{
    ChatCore::AuthorityFacts f;
    f.peer_scope = ScopeOf(peer);
    f.body_scope = ScopeOf(body);
    f.peer = peer->GetGUID().GetCounter();
    f.body = body->GetGUID().GetCounter();
    f.peer_alive = peer->IsAlive();
    f.body_alive = body->IsAlive();
    f.peer_in_combat = peer->IsInCombat();
    f.body_in_combat = body->IsInCombat();
    GroupContextSnapshot const g = Bridge::SnapshotGroupContext(peer, body);
    f.group = ChatCore::GroupFacts{ g.grouped, g.bot_in_other_group, g.sender_is_leader, g.allow_all_proven,
                                    g.in_lfg, g.in_dungeon, g.member_count };
    if (Group const* group = body->GetGroup())
    {
        f.leader = group->GetLeaderGUID().GetCounter();
        for (GroupReference const& ref : group->GetMembers())  // the members online (ALE Group:GetMembers)
            if (Player const* member = ref.GetSource())
                f.members.push_back(member->GetGUID().GetCounter());
    }
    f.selected = SelectedPlayer(peer);
    f.near15 = Near(peer, body, 15.0f);
    f.near25 = Near(peer, body, 25.0f);
    return f;
}

ChatCore::ReadyFacts ReadyFactsOf(Player* sender, Player* recipient)
{
    ChatCore::ReadyFacts f;
    f.distinct = sender != recipient;
    f.sender_is_bot = IsDrivenBot(sender);
    f.sender_in_cohort = InChatCohort(sender->GetGUID().GetCounter());
    f.in_world = sender->IsInWorld() && recipient->IsInWorld();
    f.recipient_session = recipient->GetSession() != nullptr;
    f.sender_can_speak = CanSpeak(sender);
    f.boot = !Adapter::Instance().BootId().empty();
    f.accepts_whispers = recipient->isAcceptWhispers();
    f.recipient_ignores_sender = Ignores(recipient, sender);
    f.same_team = sender->GetTeamId() == recipient->GetTeamId();
    f.same_map = sender->GetMapId() == recipient->GetMapId();
    f.same_instance = sender->GetInstanceId() == recipient->GetInstanceId();
    f.shared_phase = sender->InSamePhase(recipient);
    f.within25 = f.in_world && sender->IsInMap(recipient) && sender->IsWithinDistInMap(recipient, kSelectRange);
    f.recipient_sees_sender = f.within25 && recipient->CanSeeOrDetect(sender);
    return f;
}

ChatCore::ContextFacts ContextFactsOf(Player const* sender, Player const* recipient, std::string const& channel)
{
    ChatCore::ContextFacts f;
    f.boot = Adapter::Instance().BootId();
    f.channel = channel;
    f.sender = sender->GetGUID().GetCounter();
    f.sender_generation = LedgerGeneration(sender);
    f.recipient = recipient->GetGUID().GetCounter();
    f.recipient_generation = LedgerGeneration(recipient);
    f.map = sender->GetMapId();
    f.instance = sender->GetInstanceId();
    f.phase = ContextPhase(sender);
    f.recipient_map = recipient->GetMapId();
    f.recipient_instance = recipient->GetInstanceId();
    f.recipient_phase = ContextPhase(recipient);
    return f;
}

ChatCore::PeerFacts PeerFactsOf(Player* p, Player* peer)
{
    ChatCore::PeerFacts f;
    f.distinct = p != peer;
    f.both_bots = IsDrivenBot(p) && IsDrivenBot(peer);
    f.in_world = p->IsInWorld() && peer->IsInWorld();
    f.both_alive = p->IsAlive() && peer->IsAlive();
    f.neither_in_combat = !p->IsInCombat() && !peer->IsInCombat();
    f.same_team = p->GetTeamId() == peer->GetTeamId();
    f.same_map = p->GetMapId() == peer->GetMapId();
    f.same_instance = p->GetInstanceId() == peer->GetInstanceId();
    f.shared_phase = p->InSamePhase(peer);
    f.within25 = f.in_world && p->IsInMap(peer) && p->IsWithinDistInMap(peer, kSelectRange);
    return f;
}

// ---------- readers ----------------------------------------------------------

ReaderResult Unavailable(char const* error)
{
    ReaderResult r;
    r.ok = false;
    r.error = error;
    return r;
}

ReaderResult ReadAuthority(ReaderCall const& call)
{
    Player* body = call.body;
    if (!body)
        return Unavailable("actor_unavailable");
    Params const params(call.params);
    Player* peer = Find(params.Guid("peer"));
    if (!peer || peer == body)
        return Unavailable("peer_unavailable");
    ChatCore::AuthorityFacts const f = AuthorityFactsOf(peer, body);
    bool const enrolled = Enrolled(body->GetGUID().GetCounter());
    std::optional<std::string> ledger;
    if (enrolled)
        if (std::shared_ptr<ChatCore::Ledger> const l = LedgerOf(body))
            ledger = l->Status();
    ReaderResult r;
    r.snapshot = ChatCore::AuthoritySnapshot(f);
    r.json = ChatCore::AuthorityJson(f, call.now_ms, enrolled, ledger, IsBotSession(peer), r.snapshot);
    return r;
}

ReaderResult ReadContext(ReaderCall const& call)
{
    Player* sender = call.body;
    if (!sender)
        return Unavailable("actor_unavailable");
    Params const params(call.params);
    std::string const channel = params.Str("channel");
    if (channel != "whisper" && channel != "say")
        return Unavailable("invalid_channel");
    Player* recipient = Find(params.Guid("peer"));
    ReaderResult r;
    if (!recipient || !ChatCore::Ready(ReadyFactsOf(sender, recipient), channel))
    {
        r.json = ChatCore::NotReadyJson(call.now_ms);
        return r;
    }
    ChatCore::ContextFacts const f = ContextFactsOf(sender, recipient, channel);
    r.snapshot = ChatCore::ContextSnapshot(f);
    r.json = ChatCore::ContextJson(f, call.now_ms);
    return r;
}

ReaderResult ReadPeers(ReaderCall const& call)
{
    Player* body = call.body;
    if (!body)
        return Unavailable("actor_unavailable");
    Params const params(call.params);
    double const max = std::clamp(params.Num("max").value_or(kSelectRange), 0.0, static_cast<double>(kSelectRange));
    double const min = std::clamp(params.Num("min").value_or(0.0), 0.0, max);

    struct Candidate { std::uint64_t guid; double distance; };
    std::vector<Candidate> found;
    std::list<Player*> nearby;
    Trinity::AllWorldObjectsInRange check(body, static_cast<float>(max));
    Trinity::PlayerListSearcher<Trinity::AllWorldObjectsInRange> searcher(body, nearby, check);
    Cell::VisitWorldObjects(body, searcher, static_cast<float>(max));
    for (Player* other : nearby)
    {
        if (!other || other == body || !ChatCore::PeerEligible(PeerFactsOf(body, other)))
            continue;
        std::optional<double> const d = Distance(body, other);
        if (d && *d >= min && *d <= max)
            found.push_back({ other->GetGUID().GetCounter(), *d });
    }
    std::sort(found.begin(), found.end(), [](Candidate const& a, Candidate const& b) {
        return a.distance != b.distance ? a.distance < b.distance : a.guid < b.guid;
    });
    if (found.size() > kPeerMax)
        found.resize(kPeerMax);

    std::string s = "{\"observed_at_ms\":" + std::to_string(call.now_ms) + ",\"peers\":[";
    for (std::size_t i = 0; i < found.size(); ++i)
    {
        if (i)
            s += ',';
        char buf[32];
        std::snprintf(buf, sizeof(buf), "%.3f", found[i].distance);
        s += "{\"guid\":" + std::to_string(found[i].guid) + ",\"distance\":" + buf + "}";
    }
    ReaderResult r;
    r.json = s + "]}";
    return r;
}

ReaderResult ReadAudience(ReaderCall const& call)
{
    Player* body = call.body;
    if (!body)
        return Unavailable("actor_unavailable");
    Params const params(call.params);
    std::vector<std::uint64_t> shares;
    if (auto it = params.doc.FindMember("peers"); it != params.doc.MemberEnd() && it->value.IsArray())
    {
        std::unordered_set<std::uint64_t> seen;
        for (auto const& v : it->value.GetArray())
        {
            if (seen.size() >= kAudiencePeersMax)
                break;
            if (!v.IsUint64() || !seen.insert(v.GetUint64()).second)
                continue;
            if (Player* peer = Find(v.GetUint64()); peer && Shares(body, peer))
                shares.push_back(v.GetUint64());
        }
    }
    ReaderResult r;
    r.json = "{\"observed_at_ms\":" + std::to_string(call.now_ms) + ",\"scope\":" + JsonQuote(ScopeOf(body).Str()) +
             ",\"can_say\":" + ChatCore::Bool(Shares(body, body)) + ",\"in_group\":" + ChatCore::Bool(body->GetGroup() != nullptr) +
             ",\"attending\":false,\"shares\":" + GuidArray(shares) + "}";
    return r;
}

// ---------- gate -------------------------------------------------------------

#ifdef PLAYERBOT_V2_SOUL_COMMAND_GATE
bool CommandGate(std::uint64_t botGuidLow)
{
    return Enrolled(botGuidLow);
}
#endif

// ---------- actions ----------------------------------------------------------

using Doc = rapidjson::Document;

std::uint64_t GuidOf(rapidjson::Value const& v, char const* key)
{
    auto it = v.FindMember(key);
    return (it != v.MemberEnd() && it->value.IsUint64()) ? it->value.GetUint64() : 0;
}

std::string StrOf(rapidjson::Value const& v, char const* key)
{
    auto it = v.FindMember(key);
    return (it != v.MemberEnd() && it->value.IsString()) ? std::string(it->value.GetString()) : std::string{};
}

std::optional<std::string> OptStrOf(rapidjson::Value const& v, char const* key)
{
    auto it = v.FindMember(key);
    return (it != v.MemberEnd() && it->value.IsString()) ? std::optional<std::string>(it->value.GetString()) : std::nullopt;
}

ActionResult Fail(char const* error)
{
    return ActionResult{ error, {} };
}

ActionResult DirectedChat(Doc const& a)
{
    Player* bot = Find(GuidOf(a, "bot"));
    Player* to  = Find(GuidOf(a, "to"));
    if (!bot || !to)
        return Fail("target_unavailable");
    std::string const channel = StrOf(a, "channel");
    if (channel != "whisper" && channel != "say")
        return Fail("invalid_channel");
    std::string const raw = StrOf(a, "text");
    std::string const text = SanitizeWoWChatLine(raw, ChatCore::kDirectedTextMax);

    ChatCore::DirectedChatFacts f;
    f.decision_id = StrOf(a, "decision_id");
    f.text_size = raw.size() > ChatCore::kDirectedTextMax ? raw.size() : text.size();
    f.now_ms = Adapter::EpochMs();
    if (auto fence = a.FindMember("fence"); fence != a.MemberEnd() && fence->value.IsObject())
    {
        f.fence_snapshot = StrOf(fence->value, "snapshot");
        auto obs = fence->value.FindMember("observed_at_ms");
        f.observed_ms = ChatCore::ObservedMs(obs != fence->value.MemberEnd() && obs->value.IsNumber()
                                             ? std::optional<double>(obs->value.GetDouble()) : std::nullopt);
        f.authority_fence = OptStrOf(fence->value, "authority_snapshot");
    }
    f.ready = ChatCore::Ready(ReadyFactsOf(bot, to), channel);
    ChatCore::ContextFacts const ctx = ContextFactsOf(bot, to, channel);
    f.current_snapshot = ChatCore::ContextSnapshot(ctx);
    f.say = channel == "say";
    f.selected_near = SelectedPlayer(to) == bot->GetGUID().GetCounter() && Near(to, bot, kSelectRange);
    if (f.authority_fence)
        f.current_authority = AuthoritySnapshot(to, bot);
    if (char const* error = ChatCore::DirectedChatError(f))
        return Fail(error);

    if (channel == "whisper")
    {
        if (!Bridge::DeliverWhisperNonReentrant(bot, to, text))
            return Fail("not_ready");
    }
    else
        bot->Say(text, LANG_UNIVERSAL);  // public broadcast, never a disguised private SAY packet
    return ActionResult{ {}, ChatCore::ContextJson(ctx, f.now_ms, f.decision_id) };
}

ActionResult SelectPeer(Doc const& a)
{
    Player* bot  = Find(GuidOf(a, "bot"));
    Player* peer = Find(GuidOf(a, "peer"));
    if (!bot || !peer || !ChatCore::PeerEligible(PeerFactsOf(bot, peer)))
        return Fail("peer_ineligible");
    bot->SetSelection(peer->GetGUID());
    return {};
}

ActionResult DuelChallenge(Doc const& a)
{
    if (!ChatCore::ValidId(StrOf(a, "decision_id")))
        return Fail("invalid_decision");
    Player* bot    = Find(GuidOf(a, "bot"));
    Player* target = Find(GuidOf(a, "target"));
    if (!bot || !target || bot == target)
        return Fail("target_unavailable");
    if (!Near(bot, target, kDuelRange) || !bot->IsAlive() || !target->IsAlive() || bot->IsInCombat() || target->IsInCombat())
        return Fail("duel_ineligible");
    // The native spell performs the area/duel checks and asks the target to accept; its result is
    // a cast attempt, not a request receipt (duel.event phase requested is).
    SpellCastResult const result = bot->CastSpell(target, kDuelSpell);
    return ActionResult{ {}, "{\"cast_result\":" + std::to_string(static_cast<int>(result)) + "}" };
}

ActionResult Say(Doc const& a)
{
    Player* bot = Find(GuidOf(a, "bot"));
    std::string const text = SanitizeWoWChatLine(StrOf(a, "text"));
    if (!bot || text.empty())
        return Fail("target_unavailable");
    if (a.HasMember("selected_by"))
    {
        Player* by = Find(GuidOf(a, "selected_by"));
        if (!by || SelectedPlayer(by) != bot->GetGUID().GetCounter() || !Near(by, bot, kSelectRange))
            return Fail("not_selected");
    }
    else if (a.HasMember("near_player"))
    {
        Player* by = Find(GuidOf(a, "near_player"));
        if (!by || !Near(by, bot, kSelectRange))
            return Fail("not_near");
    }
#ifdef AI_SOUL_BRIDGE_WITH_PLAYERBOT_V2
    Playerbot::API(bot).say(text);
#else
    bot->Say(text, LANG_UNIVERSAL);
#endif
    return {};
}

ActionResult Whisper(Doc const& a)
{
    Player* bot = Find(GuidOf(a, "bot"));
    Player* to  = Find(GuidOf(a, "to"));
    std::string const text = SanitizeWoWChatLine(StrOf(a, "text"));
    if (!bot || !to || text.empty())
        return Fail("target_unavailable");
    if (!Bridge::DeliverWhisperNonReentrant(bot, to, text))
        return Fail("whisper_ineligible");
    return {};
}

ActionResult ChannelLine(Doc const& a)
{
    Player* bot = Find(GuidOf(a, "bot"));
    std::string const channel = StrOf(a, "channel");
    std::string const text = SanitizeWoWChatLine(StrOf(a, "text"));
    if (!bot || text.empty())
        return Fail("target_unavailable");
    if (channel != "general")
        return Bridge::DeliverPublicChannelLine(bot, channel, text) ? ActionResult{} : Fail("channel_unavailable");

    Channel* general = JoinedGeneral(bot);
    if (!general)
    {
        bot->UpdateLocalChannels(bot->GetZoneId());
        general = JoinedGeneral(bot);
    }
    if (!general)
        return Fail("channel_unavailable");
    if (!Shares(bot, bot))
        return Fail("cannot_say");
    general->Say(bot->GetGUID(), text, LANG_UNIVERSAL);
    return ActionResult{ {}, "{\"scope\":" + JsonQuote(ScopeOf(bot).Str()) + ",\"audience\":" + GuidArray(GeneralAudience(bot)) + "}" };
}

ActionResult GroupAction(Doc const& a)
{
    GroupActionRequest req;
    req.bot = Find(GuidOf(a, "bot"));
    req.sender = Find(GuidOf(a, "sender"));
    req.command = StrOf(a, "chat_command");
    req.completion = StrOf(a, "completion");
    req.correlation_id = StrOf(a, "correlation_id");
    req.decision_id = StrOf(a, "soul_decision_id");
    req.snapshot = OptStrOf(a, "snapshot");
    if (auto t = a.FindMember("timeout_ms"); t != a.MemberEnd() && t->value.IsNumber())
        req.timeout_ms = static_cast<std::uint32_t>(std::clamp(t->value.GetDouble(), 0.0, 60000.0));
    GroupActionStatus const st = Bridge::Instance().DispatchGroupAction(req);
    ActionResult r;
    r.data = ChatCore::GroupStatusJson(st.status, st.reason);
    if (st.status != "dispatched" && st.status != "guidance")
        r.error = st.reason.empty() ? st.status : st.reason;
    return r;
}

} // namespace

// ---------- public -----------------------------------------------------------

void Init(SoulProtocol& protocol)
{
    protocol.RegisterReader("chat_authority", &ReadAuthority);
    protocol.RegisterReader("chat_context", &ReadContext);
    protocol.RegisterReader("chat_peer", &ReadPeers);
    protocol.RegisterReader("chat_audience", &ReadAudience);
#ifdef PLAYERBOT_V2_SOUL_COMMAND_GATE
    Playerbot::BotCommandParser::SetExternalCommandGateFn(&CommandGate);
#else
    TC_LOG_ERROR("server.worldserver", "[ai-soul-chat] PlayerbotV2 lacks the soul command gate (patch 0003): "
                 "enrolled bots still run PlayerbotV2 chat commands");
#endif
#ifndef AI_MMO_CHANNEL_CAN_SAY
    TC_LOG_ERROR("server.worldserver", "[ai-soul-chat] Channel::CanSay missing (patch 0003): General audience is empty");
#endif
}

void Shutdown()
{
#ifdef PLAYERBOT_V2_SOUL_COMMAND_GATE
    Playerbot::BotCommandParser::SetExternalCommandGateFn(nullptr);
#endif
}

bool Enrolled(std::uint64_t guidLow)
{
    // Read once: changing the enrolled set requires a process restart (AiMmoSoulAuthority::Selected).
    static std::unordered_set<std::uint32_t> const enrolled = [] {
        char const* value = std::getenv("AI_MMO_SOUL_AUTHORITY_CHAT_GUIDS");
        return ChatCore::ParseAuthorityGuids(value ? value : "");
    }();
    return guidLow <= 0xffffffffULL && enrolled.count(static_cast<std::uint32_t>(guidLow)) != 0;
}

bool InChatCohort(std::uint64_t guidLow)
{
    static std::set<std::uint32_t> const cohort = ChatCore::ParseCohort(
        std::getenv("AI_MMO_SOUL_AUTONOMOUS_DUEL_GUIDS"), ChatCore::FixedCohortSize(std::getenv("AI_MMO_FIXED_COHORT_SIZE")));
    return guidLow <= 0xffffffffULL && cohort.count(static_cast<std::uint32_t>(guidLow)) != 0;
}

void OnLogin(Player* player)
{
    if (player)
        Ledgers().Login(player->GetGUID().GetCounter());
}

void OnLogout(Player* player)
{
    if (player)
        Ledgers().Logout(player->GetGUID().GetCounter());
}

std::shared_ptr<ChatCore::Ledger> LedgerOf(Player const* player)
{
    return player ? Ledgers().Get(player->GetGUID().GetCounter()) : nullptr;
}

std::uint64_t LedgerGeneration(Player const* player)
{
    std::shared_ptr<ChatCore::Ledger> const ledger = LedgerOf(player);
    return ledger ? ledger->Generation() : 0;
}

ChatCore::Scope ScopeOf(Player const* p)
{
    ChatCore::Scope s;
    s.team = p->GetTeamId() == TEAM_HORDE ? 1u : 0u;
    s.map = p->GetMapId();
    s.instance = p->GetInstanceId();
    s.phase = PhaseOf(p);
    s.zone = p->GetZoneId();
    return s;
}

bool Near(Player const* a, Player const* b, float range)
{
    if (!a || !b || !a->IsInWorld() || !b->IsInWorld())
        return false;
    return ChatCore::Near(ScopeOf(a), ScopeOf(b), Distance(a, b), range);
}

bool Shares(Player* a, Player* b)
{
    if (!a || !b)
        return false;
    ChatCore::ShareFacts f;
    f.in_world = a->IsInWorld() && b->IsInWorld();
    if (!f.in_world)
        return false;
    f.a = ScopeOf(a);
    f.b = ScopeOf(b);
    f.a_ignores_b = a != b && Ignores(a, b);
    f.b_ignores_a = a != b && Ignores(b, a);
#ifdef AI_MMO_CHANNEL_CAN_SAY
    if (Channel* general = JoinedGeneral(a))
        f.channel_can_say = general->CanSay(a->GetGUID()) && general->CanSay(b->GetGUID());
#endif
    return ChatCore::Shares(f);
}

std::vector<std::uint64_t> GeneralAudience(Player* speaker, std::size_t max)
{
    std::vector<std::uint64_t> audience;
    if (!speaker || !max)
        return audience;
    audience.push_back(speaker->GetGUID().GetCounter());
    // shares() needs the same map and instance: the speaker's map holds every possible listener.
    if (Map* map = speaker->IsInWorld() ? speaker->GetMap() : nullptr)
        for (MapReference const& ref : map->GetPlayers())
        {
            if (audience.size() >= max)
                break;
            Player* p = ref.GetSource();
            if (p && p != speaker && Shares(speaker, p))
                audience.push_back(p->GetGUID().GetCounter());
        }
    return audience;
}

std::string AuthoritySnapshot(Player* peer, Player* body)
{
    if (!peer || !body)
        return {};
    return ChatCore::AuthoritySnapshot(AuthorityFactsOf(peer, body));
}

bool Handles(std::string const& kind)
{
    return kind == "bot.directed_chat" || kind == "bot.select_peer" || kind == "bot.duel_challenge" || kind == "bot.say" ||
           kind == "bot.whisper" || kind == "bot.channel" || kind == "bot.group";
}

ActionResult Execute(std::string const& kind, std::string const& actionJson)
{
    Doc a;
    if (a.Parse(actionJson.c_str()).HasParseError() || !a.IsObject())
        return Fail("invalid_action");
    if (kind == "bot.directed_chat")
        return DirectedChat(a);
    if (kind == "bot.select_peer")
        return SelectPeer(a);
    if (kind == "bot.duel_challenge")
        return DuelChallenge(a);
    if (kind == "bot.say")
        return Say(a);
    if (kind == "bot.whisper")
        return Whisper(a);
    if (kind == "bot.channel")
        return ChannelLine(a);
    if (kind == "bot.group")
        return GroupAction(a);
    return Fail("unsupported_action");
}

} // namespace AiSoul::Chat
