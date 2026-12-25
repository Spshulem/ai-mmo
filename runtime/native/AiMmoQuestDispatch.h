#pragma once
#include "AiMmoQuestActivity.h"
#include <cstdlib>

namespace AiMmoQuestDispatch
{
inline bool Enabled()
{
    auto const* value = std::getenv("AI_MMO_CONTINUOUS_SOUL_EXECUTION_ENABLED");
    return value && std::string(value) == "1";
}
// A control-plane whitelist, not a general chat/security bypass. The action
// still checks native actor eligibility, exact scope, expiry and replay.
inline std::optional<std::string> Command(bool self, bool whisper, bool enabled, std::string const& text)
{
    if (!self || !whisper || !enabled || text.size() > 173) return {};
    if (text == "rpg do quest fence") return "fence";
    if (text.rfind("rpg do quest activity ", 0) != 0 && text.rfind("rpg do quest acquire ", 0) != 0) return {};
    auto param = text.substr(13);
    return AiMmoQuestActivity::Parse(param) ? std::optional<std::string>(param) : std::nullopt;
}
}
