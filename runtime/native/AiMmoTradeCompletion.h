#ifndef AI_MMO_TRADE_COMPLETION_H
#define AI_MMO_TRADE_COMPLETION_H

#include <atomic>
#include <memory>

// Observation of one native trade's inventory/gold transaction. Not permission
// to trade, proof of exact terms, or earning provenance. An abandoned callback
// intentionally remains Pending; neither logout nor timeout proves failure.
class AiMmoTradeCompletion
{
public:
    enum class State { Pending, Committed, Failed };
    State Read() const { return state.load(); }
    void Complete(bool committed)
    {
        State expected = State::Pending;
        state.compare_exchange_strong(expected, committed ? State::Committed : State::Failed);
    }

private:
    std::atomic<State> state{State::Pending};
};

#endif
