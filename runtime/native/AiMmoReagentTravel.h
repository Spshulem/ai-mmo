#pragma once
#include <cstdint>
#include <string_view>
#include <charconv>
namespace AiMmoReagentTravel
{
inline bool SelfCommand(bool sameActor, bool whisper, std::string_view text)
{
    if (!sameActor || !whisper || text.substr(0, 11) != "go reagent ") return false;
    auto terms = text.substr(11);
    auto space = terms.find(' ');
    if (space == std::string_view::npos) return false;
    uint32_t spell = 0, item = 0;
    auto a = std::from_chars(terms.data(), terms.data() + space, spell);
    auto b = std::from_chars(terms.data() + space + 1, terms.data() + terms.size(), item);
    return a.ec == std::errc{} && a.ptr == terms.data() + space && spell &&
        b.ec == std::errc{} && b.ptr == terms.data() + terms.size() && item;
}
// Native intention only. Restart never restores or extends it.
struct Lease
{
    uint32_t started = 0, spell = 0, item = 0, needed = 0, vendor = 0;
    bool valid = false;
    // Last selection attempt, not travel completion or a purchase receipt.
    uint32_t selectionResult = 0, selectionMs = 0;
    char const* selectionReason = "none";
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
