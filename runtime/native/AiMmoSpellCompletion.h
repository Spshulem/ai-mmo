#ifndef AI_MMO_SPELL_COMPLETION_H
#define AI_MMO_SPELL_COMPLETION_H

#include <atomic>
#include <memory>

// A retained observation of one native Spell, not permission to cast and not
// proof of item production. Consumers must also reconcile native inventory.
class AiMmoSpellCompletion
{
public:
    enum class State { Pending, Succeeded, Failed };
    State Read() const { return state.load(); }
    void Complete(bool succeeded)
    {
        State expected = State::Pending;
        state.compare_exchange_strong(expected, succeeded ? State::Succeeded : State::Failed);
    }

private:
    std::atomic<State> state{State::Pending};
};

#endif
