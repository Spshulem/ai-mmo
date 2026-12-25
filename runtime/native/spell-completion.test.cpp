#include "AiMmoSpellCompletion.h"
#include <cassert>

int main()
{
    using State = AiMmoSpellCompletion::State;
    auto publisher = std::make_shared<AiMmoSpellCompletion>();
    std::shared_ptr<AiMmoSpellCompletion const> observer = publisher;
    assert(observer->Read() == State::Pending);
    publisher->Complete(true);
    assert(observer->Read() == State::Succeeded);
    publisher->Complete(false);
    assert(observer->Read() == State::Succeeded);
    publisher.reset();
    assert(observer->Read() == State::Succeeded); // No retained Spell pointer.

    auto failed = std::make_shared<AiMmoSpellCompletion>();
    failed->Complete(false);
    failed->Complete(true);
    assert(failed->Read() == State::Failed);

    auto abandoned = std::make_shared<AiMmoSpellCompletion>();
    observer = abandoned;
    abandoned.reset();
    assert(observer->Read() == State::Pending); // Destruction is not success.
}
