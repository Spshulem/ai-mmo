#pragma once
#include "AiMmoDungeonAuthority.h"
#include <optional>

namespace AiMmoDungeonAuthority
{
// Cross-thread input contains values only. Native state is touched by the AI
// update consumer, never by Lua enqueue/read callbacks or peer Player access.
class Mailbox
{
public:
    struct View { Request request; bool dispatch = false, cancel = false; std::string phase, reason; uint64_t observed = 0, queuedAt = 0; };
private:
    std::mutex mutex;
    std::optional<View> current;
    std::set<std::string> usedRuns, usedLeases;
    static bool Terminal(std::string const& phase)
    { return phase == "denied" || phase == "cancelled" || phase == "expired" || phase == "failed" || phase == "preparation_ended"; }
public:
    template<class Selected>
    bool Submit(Request const& r, uint64_t now, uint32_t body, uint64_t generation, std::string const& boot, Selected selected)
    {
        std::lock_guard<std::mutex> lock(mutex);
        if (r.body != body || r.boot != boot || !Valid(r, now, selected)) return false;
        Member const* owner = nullptr;
        for (auto const& member : r.roster) if (member.body == body) owner = &member;
        if (!owner || owner->generation != generation) return false;
        if (current && current->request == r) return !current->cancel && !Terminal(current->phase);
        if ((current && !Terminal(current->phase)) || usedRuns.size() >= 128 ||
            usedRuns.count(r.run) || usedLeases.count(owner->lease)) return false;
        usedRuns.insert(r.run); usedLeases.insert(owner->lease);
        current = View{r, false, false, "submitted", "owner_update_pending", 0}; return true;
    }
    template<class Withdraw>
    bool Command(std::string const& lease, uint64_t generation, bool cancel, Withdraw withdraw)
    {
        std::lock_guard<std::mutex> lock(mutex);
        if (!current || Terminal(current->phase)) return false;
        for (auto const& member : current->request.roster)
            if (member.body == current->request.body && member.lease == lease && member.generation == generation)
            {
                if (cancel) { current->cancel = true; withdraw(current->request); }
                else if (!current->cancel) current->dispatch = true;
                else return false;
                return true;
            }
        return false;
    }
    bool Command(std::string const& lease, uint64_t generation, bool cancel)
    { return Command(lease, generation, cancel, [](Request const&) {}); }
    // Serialize one native owner pulse with submit/cancel. Once cancellation
    // acknowledges and withdraws its gate, no stale pulse can republish it.
    // The callback must not call another method on this mailbox.
    template<class Consume>
    void Process(Consume consume)
    {
        std::lock_guard<std::mutex> lock(mutex);
        if (current && !Terminal(current->phase)) consume(*current);
    }
    std::optional<View> Read()
    { std::lock_guard<std::mutex> lock(mutex); return current; }
    bool Update(Request const& exact, uint64_t now, std::string const& phase, std::string const& reason)
    {
        std::lock_guard<std::mutex> lock(mutex);
        if (!current || !(current->request == exact) || Terminal(current->phase)) return false;
        // A cancellation queued while the owner was processing cannot be lost
        // by publishing an older receipt. It remains pending for that consumer.
        current->phase = phase; current->reason = reason; current->observed = now; return true;
    }
};

inline bool ParseRoster(std::string const& text, std::array<Member, 5>& roster)
{
    if (text.empty() || text.size() > 1024) return false;
    std::size_t at = 0;
    auto number = [&](uint64_t maximum, uint64_t& value, char separator) {
        value = 0; unsigned digits = 0;
        while (at < text.size() && text[at] >= '0' && text[at] <= '9') {
            unsigned digit = unsigned(text[at++] - '0'); ++digits;
            if (value > maximum / 10 || (value == maximum / 10 && digit > maximum % 10)) return false;
            value = value * 10 + digit;
        }
        return digits && value && at < text.size() && text[at++] == separator;
    };
    for (unsigned i = 0; i < 5; ++i) {
        uint64_t body, generation, role;
        if (!number(0xffffffffULL, body, ':') || !number(9007199254740991ULL, generation, ':') ||
            !number(8, role, ':') || (role != 2 && role != 4 && role != 8) || at + 36 > text.size()) return false;
        auto lease = text.substr(at, 36); at += 36;
        if (!AiMmoSoulAuthority::ValidId(lease)) return false;
        roster[i] = Member{uint32_t(body), uint32_t(role), generation, lease};
        if (i < 4 && (at >= text.size() || text[at++] != ';')) return false;
    }
    return at == text.size();
}
}
