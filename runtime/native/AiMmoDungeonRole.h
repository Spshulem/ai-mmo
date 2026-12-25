#pragma once
#include "Playerbots.h"
#include "AiFactory.h"
#include "LfgActions.h"
#include "LFGMgr.h"
#include "DBCStores.h"
#include "AiMmoContinuousDuel.h"

namespace AiMmoDungeonAuthority
{
// Reads existing native talents only. No initialization or queue side effect.
class SoulDungeonRoleReader : public LfgJoinAction
{
public:
    explicit SoulDungeonRoleReader(PlayerbotAI* ai) : LfgJoinAction(ai) {}
    uint32 Read() { return GetRoles(); }
};
}
