#ifndef AI_MMO_SPELL_COMPLETION_H
#define AI_MMO_SPELL_COMPLETION_H

#include <atomic>
#include <cstdint>
#include <chrono>
#include <memory>

// A retained observation of one native Spell, not permission to cast and not
// proof of item production. Consumers must also reconcile native inventory.
class AiMmoSpellCompletion
{
public:
    enum class State { Pending, Succeeded, Failed };
    // A stable observation identity, not a reused Spell address or permission.
    // Timing observers may attach late, but can count only subsequent progress.
    uint64_t Identity() const { return identity; }
    static uint64_t ClockNow()
    {
        return std::chrono::duration_cast<std::chrono::milliseconds>(
            std::chrono::steady_clock::now().time_since_epoch()).count();
    }
    State Read() const { return state.load(); }
    void Complete(bool succeeded)
    {
        State expected = State::Pending;
        state.compare_exchange_strong(expected, succeeded ? State::Succeeded : State::Failed);
    }

private:
    inline static std::atomic<uint64_t> sequence{0};
    uint64_t const identity = ++sequence;
    std::atomic<State> state{State::Pending};
};

#endif
