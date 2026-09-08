#pragma once
#include <cstdint>
namespace AiMmoReagentTravel
{
// Native intention only. Restart never restores or extends it.
struct Lease
{
    uint32_t started = 0, spell = 0, item = 0, needed = 0, vendor = 0;
    bool valid = false;
    void Start(uint32_t now, uint32_t recipe, uint32_t reagent, uint32_t count, uint32_t entry)
    {
        started = now; spell = recipe; item = reagent; needed = count; vendor = entry;
        valid = recipe && reagent && count && entry;
    }
    bool Active(uint32_t now, bool eligible, uint32_t selectedVendor, uint32_t owned)
    {
        if (!valid) return false;
        if (uint32_t(now - started) >= 300000 || !eligible || selectedVendor != vendor || owned >= needed)
            valid = false;
        return valid;
    }
};
}
