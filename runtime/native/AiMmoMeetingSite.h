#pragma once
#include <cmath>
#include <cstdint>

namespace AiMmoRendezvous
{
struct SitePoint { uint32_t map, phase; double x, y, z; };
inline bool SharedSite(SitePoint const& a, SitePoint const& b, SitePoint const& site, bool friendlyA, bool friendlyB)
{
    auto finite = [](SitePoint const& p) { return p.phase && std::isfinite(p.x) && std::isfinite(p.y) && std::isfinite(p.z); };
    auto distance = [&](SitePoint const& p) { return std::hypot(std::hypot(p.x-site.x, p.y-site.y), p.z-site.z); };
    return friendlyA && friendlyB && finite(a) && finite(b) && finite(site) &&
        a.map == site.map && b.map == site.map && (a.phase & b.phase & site.phase) != 0 &&
        distance(a) <= 5000.0 && distance(b) <= 5000.0;
}
}
