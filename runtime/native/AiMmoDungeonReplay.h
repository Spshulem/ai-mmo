#pragma once
#include "AiMmoDungeonAuthority.h"
#include <cerrno>
#include <fcntl.h>
#include <sys/stat.h>
#include <unistd.h>

namespace AiMmoDungeonAuthority
{
class ReplayDirectory
{
    int fd = -1;
    static bool PrivateOwnedDirectory(int directory)
    {
        struct stat info{};
        return directory >= 0 && fstat(directory, &info) == 0 && S_ISDIR(info.st_mode) &&
            info.st_uid == geteuid() && !(info.st_mode & (S_IWGRP | S_IWOTH));
    }
public:
    // Parent is opened by trusted native code, never by a model or HTTP input.
    // Reject symlinks, unexpected ownership and shared writable directories.
    explicit ReplayDirectory(int parent)
    {
        if (!PrivateOwnedDirectory(parent)) return;
        if (mkdirat(parent, "ai-mmo-dungeon-once", 0700) != 0 && errno != EEXIST) return;
        int child = openat(parent, "ai-mmo-dungeon-once", O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
        if (!PrivateOwnedDirectory(child) || fsync(parent) != 0)
        { if (child >= 0) close(child); return; }
        fd = child;
    }
    ~ReplayDirectory() { if (fd >= 0) close(fd); }
    ReplayDirectory(ReplayDirectory const&) = delete;
    ReplayDirectory& operator=(ReplayDirectory const&) = delete;
    bool Ready() const { return fd >= 0; }

    template<class Sync>
    bool Reserve(Request const& request, Member const& owner, Sync sync)
    {
        if (!Ready() || !AiMmoSoulAuthority::ValidId(request.run) ||
            !AiMmoSoulAuthority::ValidId(request.dispatch) || !AiMmoSoulAuthority::ValidId(request.boot) ||
            !AiMmoSoulAuthority::ValidId(owner.lease) || request.dungeon != 6 || request.map != 36 || request.team > 1 ||
            !owner.body || owner.body != request.body || !owner.generation)
            return false;
        bool matched = false;
        for (auto const& member : request.roster) if (member == owner) matched = true;
        if (!matched) return false;
        std::string const suffix = "-" + std::to_string(owner.body);
        // Shared run/dispatch identities have one marker per independently
        // consenting body. A lease may never be reused by any other body.
        std::array<std::string, 3> names{{"run-" + request.run + suffix,
            "dispatch-" + request.dispatch + suffix, "lease-" + owner.lease}};
        for (auto const& name : names)
        {
            int marker = openat(fd, name.c_str(), O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0600);
            if (marker < 0) return false;
            bool durable = sync(marker) == 0;
            if (close(marker) != 0) durable = false;
            // Persist both the inode and its directory entry before execution.
            if (!durable || sync(fd) != 0) return false;
        }
        // Failure intentionally retains every created marker. Partial writes,
        // a crash or a lost response can lose a run, never replay an execution.
        return true;
    }
    bool Reserve(Request const& request, Member const& owner)
    { return Reserve(request, owner, [](int descriptor) { return fsync(descriptor); }); }
};

inline bool ReserveDungeonOnce(Request const& request, Member const& owner)
{
    int parent = open("/azerothcore/env/dist/logs", O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
    if (parent < 0) return false;
    ReplayDirectory replay(parent);
    bool result = replay.Reserve(request, owner);
    if (close(parent) != 0) result = false;
    return result;
}
}
