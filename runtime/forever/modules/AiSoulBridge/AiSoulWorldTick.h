// SPDX-License-Identifier: GPL-2.0-or-later
// AiSoulWorldTick - world-tick history with AzerothCore's UpdateTime read API.
//
// 3.3.5 load gates and objective snapshots read sWorldUpdateTime
// (GetLastUpdateTime, GetMaxUpdateTimeOfCurrentTable, GetPercentile(95)).
// TrinityCore's UpdateTime keeps only the last diff, so the AiSoulBridge world
// script feeds every world-tick diff here. Same table (500 diffs), same
// dataset size rule, same max-of-current/last-table and the same linearly
// interpolated percentile as AzerothCore's UpdateTime, including the mutex the
// 3.3.5 realm added (azerothcore-update-time-thread-safety.patch), because map
// threads read it while the world thread writes.
//
// Engine-free: tests/world-tick.test.cpp builds it standalone.

#pragma once

#include <algorithm>
#include <array>
#include <cmath>
#include <cstdint>
#include <mutex>

namespace AiSoul
{

class WorldTick
{
public:
    static constexpr std::size_t kTableSize = 500;  // AzerothCore AVG_DIFF_COUNT

    void UpdateWithDiff(std::uint32_t diff)
    {
        std::lock_guard<std::recursive_mutex> lock(mutex_);
        needsReorder_ = true;
        total_ = total_ - table_[index_] + diff;
        table_[index_] = diff;
        if (diff > max_) max_ = diff;
        if (diff > maxOfCurrentTable_) maxOfCurrentTable_ = diff;
        if (++index_ >= table_.size())
        {
            index_ = 0;
            maxOfLastTable_ = maxOfCurrentTable_;
            maxOfCurrentTable_ = 0;
        }
        if (table_[table_.size() - 1])
            average_ = static_cast<std::uint32_t>(total_ / table_.size());
        else if (index_)
            average_ = static_cast<std::uint32_t>(total_ / index_);
    }

    std::uint32_t GetLastUpdateTime() const
    {
        std::lock_guard<std::recursive_mutex> lock(mutex_);
        return table_[index_ != 0 ? index_ - 1 : table_.size() - 1];
    }

    std::uint32_t GetAverageUpdateTime() const
    {
        std::lock_guard<std::recursive_mutex> lock(mutex_);
        return average_;
    }

    std::uint32_t GetMaxUpdateTime() const
    {
        std::lock_guard<std::recursive_mutex> lock(mutex_);
        return max_;
    }

    std::uint32_t GetMaxUpdateTimeOfCurrentTable() const
    {
        std::lock_guard<std::recursive_mutex> lock(mutex_);
        return std::max(maxOfCurrentTable_, maxOfLastTable_);
    }

    std::uint32_t GetDatasetSize() const
    {
        std::lock_guard<std::recursive_mutex> lock(mutex_);
        return DatasetSize();
    }

    std::uint32_t GetPercentile(std::uint8_t p)
    {
        std::lock_guard<std::recursive_mutex> lock(mutex_);
        if (needsReorder_)
        {
            ordered_ = table_;
            std::sort(ordered_.begin(), ordered_.begin() + DatasetSize());
            needsReorder_ = false;
        }
        std::uint32_t const size = DatasetSize();
        if (!size)
            return 0;
        double const index = (double(p) / 100.0) * double(size - 1);
        if (index == std::floor(index))
            return ordered_[static_cast<std::size_t>(index)];
        std::size_t const lower = static_cast<std::size_t>(std::floor(index));
        std::size_t const upper = static_cast<std::size_t>(std::ceil(index));
        double const fraction = index - double(lower);
        return static_cast<std::uint32_t>(double(ordered_[lower]) * (1 - fraction) + double(ordered_[upper]) * fraction);
    }

private:
    std::uint32_t DatasetSize() const
    {
        return table_[table_.size() - 1] == 0 ? static_cast<std::uint32_t>(index_) : static_cast<std::uint32_t>(table_.size());
    }

    mutable std::recursive_mutex mutex_;
    std::array<std::uint32_t, kTableSize> table_{};
    std::array<std::uint32_t, kTableSize> ordered_{};
    std::size_t   index_ = 0;
    std::uint64_t total_ = 0;
    std::uint32_t average_ = 0, max_ = 0, maxOfCurrentTable_ = 0, maxOfLastTable_ = 0;
    bool          needsReorder_ = true;
};

/** The world server's tick history (fed by the AiSoulBridge world script). */
inline WorldTick& WorldTicks()
{
    static WorldTick instance;
    return instance;
}

} // namespace AiSoul
