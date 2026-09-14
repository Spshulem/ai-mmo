#ifndef AI_MMO_SOUL_AUTHORITY_H
#define AI_MMO_SOUL_AUTHORITY_H

#include <chrono>
#include <atomic>
#include <cstdint>
#include <cstdlib>
#include <mutex>
#include <optional>
#include <string>
#include <unordered_set>

// Per-Player lifetime, not a global GUID cache. A new native session cannot
// inherit an old object's approval. This fences chat commands, not RPG plans.
namespace AiMmoSoulAuthority
{
inline std::uint64_t Now()
{
    return std::chrono::duration_cast<std::chrono::milliseconds>(
        std::chrono::steady_clock::now().time_since_epoch()).count();
}
inline bool ValidId(std::string const& id)
{
    if (id.size() != 36) return false;
    for (std::size_t i = 0; i < id.size(); ++i)
    {
        if (i == 8 || i == 13 || i == 18 || i == 23) { if (id[i] != '-') return false; }
        else if (!((id[i] >= '0' && id[i] <= '9') || (id[i] >= 'a' && id[i] <= 'f'))) return false;
    }
    return true;
}
inline bool Command(std::string const& command)
{
    return command == "invite" || command == "lfg 5" || command == "follow" || command == "leave";
}
inline bool Selected(std::uint32_t guid)
{
    // Read once: changing cohort requires an explicit process restart.
    static std::unordered_set<std::uint32_t> const cohort = [] {
        std::unordered_set<std::uint32_t> result;
        char const* value = std::getenv("AI_MMO_SOUL_AUTHORITY_CHAT_GUIDS");
        std::string text = value ? value : "";
        if (text.size() > 32768) return result;
        std::uint64_t number = 0; bool digit = false;
        for (char c : text + ",")
        {
            if (c >= '0' && c <= '9')
            {
                number = number * 10 + (c - '0'); digit = true;
                if (number > 0xffffffffULL) return std::unordered_set<std::uint32_t>{};
            }
            else if (c == ',' && digit && number > 0)
            { result.insert(static_cast<std::uint32_t>(number)); number = 0; digit = false; }
            else return std::unordered_set<std::uint32_t>{};
        }
        return result;
    }();
    return cohort.count(guid) != 0;
}

class Ledger
{
    struct Permit { std::string id, command; std::uint32_t peer; std::uint64_t deadline, peerGeneration; };
    inline static std::atomic<std::uint64_t> nextGeneration{0};
    std::uint64_t const generation = ++nextGeneration;
    std::mutex mutex;
    std::optional<Permit> offered, queued;
    std::unordered_set<std::string> used;
    std::uint64_t denied = 0, consumed = 0;
public:
    std::uint64_t Generation() const { return generation; }
    bool Begin(std::string const& id, std::uint32_t peer, std::string const& command, std::uint64_t now, std::uint64_t peerGeneration = 1)
    {
        std::lock_guard<std::mutex> lock(mutex);
        // An interrupted adapter may never call End. Release expired slots,
        // but retain their IDs so recovery cannot replay an uncertain command.
        if (offered && now >= offered->deadline) offered.reset();
        if (queued && now >= queued->deadline) queued.reset();
        if (offered || queued || !peer || !ValidId(id) || !Command(command) || used.count(id) || used.size() >= 1024)
            return false;
        // Retain consumed/rejected identities until this Player is destroyed.
        // Saturation blocks new commands; it never evicts replay protection.
        used.insert(id);
        offered = Permit{id, command, peer, now + 5000, peerGeneration};
        return true;
    }
    std::string Enqueue(std::uint32_t peer, std::string const& command, std::uint64_t now, std::uint64_t peerGeneration = 1)
    {
        std::lock_guard<std::mutex> lock(mutex);
        if (!offered || queued || offered->peer != peer || offered->command != command || now >= offered->deadline || offered->peerGeneration != peerGeneration)
        { ++denied; return {}; }
        queued = offered;
        return queued->id;
    }
    bool End(std::string const& id)
    {
        std::lock_guard<std::mutex> lock(mutex);
        if (!offered || offered->id != id) return false;
        bool accepted = queued && queued->id == id;
        offered.reset();
        return accepted;
    }
    bool Consume(std::string const& id, std::uint32_t peer, std::string const& command, std::uint64_t now, std::uint64_t peerGeneration = 1)
    {
        std::lock_guard<std::mutex> lock(mutex);
        if (!queued || id.empty() || queued->id != id || queued->peer != peer || queued->command != command)
        { ++denied; return false; }
        bool current = now < queued->deadline && queued->peerGeneration == peerGeneration;
        queued.reset();
        if (current) ++consumed; else ++denied;
        return current;
    }
    std::string Status()
    {
        std::lock_guard<std::mutex> lock(mutex);
        return "chat_only=1 denied=" + std::to_string(denied) + " consumed=" + std::to_string(consumed) +
            " queued=" + std::to_string(queued.has_value()) + " retained=" + std::to_string(used.size());
    }
};
}
#endif
