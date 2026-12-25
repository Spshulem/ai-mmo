#pragma once
#include "AiMmoDungeonAuthority.h"
#include <map>
#include <algorithm>

namespace AiMmoDungeonAuthority
{
// Immutable owner-published values only; no Player references cross threads.
class Gate final : public Observer
{
    struct Record { Request request; uint64_t observed; bool queued; };
    std::mutex mutex;
    std::string boot;
    std::map<uint32_t, Record> records;
    std::set<std::string> retired;
    bool saturated = false;
    bool (*selected)(uint32_t);
    void Retire(std::string const& run) noexcept
    {
        if (retired.count(run)) return;
        if (retired.size() >= 12800) { saturated = true; return; }
        try { retired.insert(run); } catch (...) { saturated = true; }
    }
    bool AllowsLocked(Request const& r, uint64_t now, bool requireQueued)
    {
        if (!selected || saturated || r.boot != boot || retired.count(r.run) || !Valid(r, now, selected)) return false;
        for (auto const& member : r.roster)
        {
            auto found = records.find(member.body);
            if (found == records.end()) return false;
            auto const& record = found->second;
            if (!SameRun(r, record.request) || record.request.body != member.body ||
                now < record.observed || now - record.observed > 5000 || (requireQueued && !record.queued)) return false;
        }
        return true;
    }
public:
    explicit Gate(bool (*cohort)(uint32_t)) : selected(cohort) {}
    bool BindBoot(std::string const& current)
    {
        std::lock_guard<std::mutex> lock(mutex);
        if (!AiMmoSoulAuthority::ValidId(current)) return false;
        if (current != boot) { boot = current; records.clear(); retired.clear(); saturated = false; }
        return true;
    }
    bool Publish(Request const& r, uint64_t now, bool queued) override
    {
        std::lock_guard<std::mutex> lock(mutex);
        if (!selected || saturated || r.boot != boot || retired.count(r.run) || !Valid(r, now, selected)) return false;
        auto found = records.find(r.body);
        if (found != records.end())
        {
            auto const& previous = found->second;
            if (!(previous.request == r) || now < previous.observed)
            { Retire(previous.request.run); records.erase(found); return false; }
            found->second = Record{r, now, queued || previous.queued}; return true;
        }
        if (records.size() >= 100) return false;
        records.emplace(r.body, Record{r, now, queued}); return true;
    }
    void Withdraw(Request const& r) noexcept override
    {
        std::lock_guard<std::mutex> lock(mutex);
        auto found = records.find(r.body);
        // Delayed old Player teardown cannot cancel its replacement.
        if (found == records.end() || !(found->second.request == r)) return;
        Retire(r.run); records.erase(found);
    }
    bool Allows(Request const& r, uint64_t now)
    { std::lock_guard<std::mutex> lock(mutex); return AllowsLocked(r, now, false); }
    bool AllowsProposal(std::array<uint32_t, 5> bodies, uint32_t dungeon, uint64_t now, std::string const& currentBoot)
    {
        std::lock_guard<std::mutex> lock(mutex);
        std::sort(bodies.begin(), bodies.end());
        if (dungeon != 6 || currentBoot != boot || bodies[0] == 0) return false;
        auto first = records.find(bodies[0]);
        if (first == records.end()) return false;
        auto const& r = first->second.request;
        for (unsigned i = 0; i < 5; ++i) if (bodies[i] != r.roster[i].body) return false;
        return AllowsLocked(r, now, true);
    }
};
}
