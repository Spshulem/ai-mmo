#include "../runtime/native/AiMmoDungeonReplay.h"
#include <cassert>
#include <cerrno>
#include <dirent.h>
#include <sys/wait.h>

using namespace AiMmoDungeonAuthority;
std::string Id(unsigned n)
{ auto s = std::to_string(n); return "00000000-0000-4000-8000-" + std::string(12 - s.size(), '0') + s; }
Request Fixture(unsigned serial = 0)
{
    Request r; r.run = Id(100 + serial); r.dispatch = Id(200 + serial); r.boot = Id(3);
    r.body = 10; r.dungeon = 6; r.map = 36; r.expires = 301000;
    for (unsigned i = 0; i < 5; ++i) r.roster[i] = {10 + i, i == 0 ? 2u : i == 1 ? 4u : 8u, 50 + i, Id(1000 + serial * 5 + i)};
    return r;
}
struct TemporaryDirectory
{
    char path[64] = "/tmp/aimmo-dungeon-replay-XXXXXX";
    int fd;
    TemporaryDirectory() { assert(mkdtemp(path)); fd = open(path, O_RDONLY | O_DIRECTORY | O_CLOEXEC); assert(fd >= 0); }
    ~TemporaryDirectory()
    {
        int child = openat(fd, "ai-mmo-dungeon-once", O_RDONLY | O_DIRECTORY | O_NOFOLLOW);
        if (child >= 0) {
            DIR* contents = fdopendir(child); assert(contents);
            while (auto* entry = readdir(contents)) {
                std::string name(entry->d_name);
                if (name == "." || name == "..") continue;
                assert(unlinkat(child, name.c_str(), 0) == 0);
            }
            closedir(contents);
            assert(unlinkat(fd, "ai-mmo-dungeon-once", AT_REMOVEDIR) == 0);
        } else {
            // Some tests deliberately install a file/symlink instead of a store.
            unlinkat(fd, "ai-mmo-dungeon-once", 0);
        }
        close(fd); assert(rmdir(path) == 0);
    }
};
int main()
{
    auto selected = [](uint32_t body) { return body >= 10 && body <= 109; };
    TemporaryDirectory temp;
    Request r = Fixture();
    {
        ReplayDirectory store(temp.fd); assert(store.Ready());
        Ledger ledger; assert(ledger.Admit(r, 1000, 10, 50, r.boot, true, selected));
        assert(ledger.Consume(r, 1001, 10, 50, r.boot, true,
            [&](auto const& request, auto const& owner) { return store.Reserve(request, owner); }));
        assert(!store.Reserve(r, r.roster[0]));
        // Each independently consenting actor can reserve this same exact run.
        for (unsigned i = 1; i < 5; ++i) {
            auto peer = r; peer.body = r.roster[i].body;
            assert(store.Reserve(peer, peer.roster[i]));
        }
        // No body can reuse a lease by changing run/dispatch identity.
        auto reused = Fixture(1); reused.roster[0].lease = r.roster[0].lease;
        assert(!store.Reserve(reused, reused.roster[0]));
        auto invalid = Fixture(2); invalid.run = "../../escape";
        assert(!store.Reserve(invalid, invalid.roster[0]));
        assert(!store.Reserve(r, r.roster[1]));
        auto owner = r.roster[0]; owner.generation++;
        assert(!store.Reserve(r, owner));
    }
    // A fresh native process reopens the actual filesystem and denies replay.
    pid_t restart = fork(); assert(restart >= 0);
    if (restart == 0) {
        ReplayDirectory reopened(temp.fd);
        _exit(reopened.Ready() && !reopened.Reserve(r, r.roster[0]) ? 0 : 1);
    }
    int status; assert(waitpid(restart, &status, 0) == restart && WIFEXITED(status) && WEXITSTATUS(status) == 0);
    // Concurrent processes race exclusive markers, not an in-memory mutex.
    auto concurrent = Fixture(3);
    std::array<pid_t, 2> children{};
    for (auto& child : children) {
        child = fork(); assert(child >= 0);
        if (child == 0) { ReplayDirectory store(temp.fd); _exit(store.Reserve(concurrent, concurrent.roster[0]) ? 0 : 1); }
    }
    unsigned winners = 0;
    for (auto child : children) { assert(waitpid(child, &status, 0) == child && WIFEXITED(status)); winners += WEXITSTATUS(status) == 0; }
    assert(winners == 1);
    // Any failed durability step burns the partial reservation across reopen.
    for (unsigned failure = 1; failure <= 6; ++failure) {
        auto uncertain = Fixture(10 + failure); unsigned calls = 0;
        {
            ReplayDirectory store(temp.fd);
            assert(!store.Reserve(uncertain, uncertain.roster[0], [&](int descriptor) {
                if (++calls == failure) { errno = EIO; return -1; }
                return fsync(descriptor);
            }));
            assert(calls == failure);
        }
        ReplayDirectory reopened(temp.fd); assert(!reopened.Reserve(uncertain, uncertain.roster[0]));
    }
    { ReplayDirectory invalid(-1); assert(!invalid.Ready()); assert(!invalid.Reserve(r, r.roster[0])); }
    {
        TemporaryDirectory symlink;
        assert(symlinkat(temp.path, symlink.fd, "ai-mmo-dungeon-once") == 0);
        ReplayDirectory denied(symlink.fd); assert(!denied.Ready());
    }
    {
        TemporaryDirectory writable;
        assert(fchmod(writable.fd, 0777) == 0);
        ReplayDirectory denied(writable.fd); assert(!denied.Ready());
        assert(fchmod(writable.fd, 0700) == 0);
    }
}
