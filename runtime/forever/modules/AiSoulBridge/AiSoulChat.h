// SPDX-License-Identifier: GPL-2.0-or-later
// AiSoulChat - WoW Forever engine side of the chat families F1-F3
// (docs/ADAPTER_PROTOCOL_V2.md "Chat families"): the chat_authority, chat_context,
// chat_peer and chat_audience readers, the chat actions (bot.directed_chat,
// bot.select_peer, bot.duel_challenge, bot.say, bot.whisper, bot.channel, bot.group),
// the per-body-login permit ledgers, General-channel scope/audience, and the
// PlayerbotV2 command gate (runtime/forever/patches/0003). Engine-free logic lives in
// AiSoulChatCore.h.
//
// Threading: readers and actions run on the world thread (the adapter executor);
// login/logout, scope and audience helpers may run on map threads for bodies of that map.

#pragma once

#include "AiSoulChatCore.h"
#include "Define.h"

#include <cstdint>
#include <memory>
#include <string>
#include <vector>

class Player;

namespace AiSoul
{
namespace Chat
{

/** Registers the readers and installs the PlayerbotV2 command gate (world thread, after Adapter::Init). */
void Init(SoulProtocol& protocol);
void Shutdown();

/** The body's guid is in AI_MMO_SOUL_AUTHORITY_CHAT_GUIDS (read once per process). Any thread. */
bool Enrolled(std::uint64_t guidLow);
/** The body is in the chat cohort AI_MMO_SOUL_AUTONOMOUS_DUEL_GUIDS (AI_MMO_FIXED_COHORT_SIZE ids). Any thread. */
bool InChatCohort(std::uint64_t guidLow);

/** A body logged in: a new permit ledger and chat ledger generation. */
void OnLogin(Player* player);
void OnLogout(Player* player);
std::shared_ptr<ChatCore::Ledger> LedgerOf(Player const* player);
std::uint64_t LedgerGeneration(Player const* player);

/** team:map:instance:phase:zone (phase = lowest phase id, 0 unphased). */
ChatCore::Scope ScopeOf(Player const* player);
/** near(a, b, r): same scope and distance <= r. */
bool Near(Player const* a, Player const* b, float range);
/** shares(a, b) on General (channel id 1). */
bool Shares(Player* a, Player* b);
/** The speaker and every player sharing General with it, speaker first, at most `max`. */
std::vector<std::uint64_t> GeneralAudience(Player* speaker, std::size_t max = 400);
/** chat_authority(peer = peer) snapshot of `body` (02_soul_authority.lua A.snapshot(peer, body)). */
std::string AuthoritySnapshot(Player* peer, Player* body);

struct ActionResult
{
    std::string error;  // "" = ok
    std::string data;   // JSON object ("" = none)
};

/** Is `kind` one of the chat actions Execute runs? */
bool Handles(std::string const& kind);
/** Runs a chat action (world thread). */
ActionResult Execute(std::string const& kind, std::string const& actionJson);

} // namespace Chat
} // namespace AiSoul
