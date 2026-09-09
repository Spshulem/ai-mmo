-- Pinned UnitDefines.h: UNIT_STATE_IN_FLIGHT = 0x00000100.
-- ALE exposes HasUnitState, not IsInFlight. IsTaxi means flight-master NPC.
-- These are read-only prechecks; native execution remains the final authority.
function AI_MMO.profession_body_ready(player,ungrouped)
    local ok,ready=pcall(function()
        return player:IsAlive() and not player:IsInCombat() and not player:IsMoving()
            and not player:HasUnitState(0x00000100) and not player:IsCasting()
            and (not ungrouped or not player:GetGroup())
    end)
    return ok and ready==true
end
