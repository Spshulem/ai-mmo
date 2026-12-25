// SPDX-License-Identifier: GPL-2.0-or-later
// AiSoulLeases - engine-free core of the unified soul adapter protocol v2
// (docs/ADAPTER_PROTOCOL_V2.md): the reader registry behind soul.observe and the
// fenced lease registry behind soul.lease.start/step/cancel + lease.update.
//
// No TrinityCore includes: the adapter supplies body lookup and event emission
// through Hooks, so this file also builds in standalone tests
// (tests/soul-leases.test.cpp). All calls happen on one thread (the world
// thread in the adapter).
//
// Adding a family:
//
//   protocol.RegisterReader("quest_snapshot", [](ReaderCall const& c) {
//       ReaderResult r;  r.json = "{...,\"observed_at_ms\":..,\"snapshot\":\"..\"}";
//       r.snapshot = "...";  return r; });
//
//   class QuestLease : public NativeLease { ... Admit/Step/Poll/Cancel ... };
//   LeaseAdapterSpec spec;
//   spec.reader = "quest_snapshot";            // fences fence.snapshot
//   spec.steps  = { { "dispatch", { "admitted" } } };   // step -> allowed phases
//   spec.make   = [] { return std::make_unique<QuestLease>(); };
//   protocol.RegisterLeaseAdapter("quest_activity", std::move(spec));
//
// One NativeLease instance exists per admitted lease. The engine calls Admit once,
// Step for each accepted soul.lease.step, Poll every tick until a terminal, and
// Cancel when the lease is cancelled, revoked (body gone / generation changed),
// or expired. It never retries native work and emits exactly one terminal.

#pragma once

#include <algorithm>
#include <cstdint>
#include <cstdio>
#include <exception>
#include <functional>
#include <map>
#include <memory>
#include <optional>
#include <string>
#include <unordered_map>
#include <utility>
#include <vector>

class Player;

namespace AiSoul
{

/** JSON string literal (with quotes) for `s`. */
inline std::string JsonQuote(std::string const& s)
{
    std::string out;
    out.reserve(s.size() + 2);
    out += '"';
    for (unsigned char c : s)
    {
        switch (c)
        {
            case '"':  out += "\\\""; break;
            case '\\': out += "\\\\"; break;
            case '\n': out += "\\n"; break;
            case '\r': out += "\\r"; break;
            case '\t': out += "\\t"; break;
            default:
                if (c < 0x20)
                {
                    char buf[8];
                    std::snprintf(buf, sizeof(buf), "\\u%04x", c);
                    out += buf;
                }
                else
                    out += static_cast<char>(c);
        }
    }
    out += '"';
    return out;
}

/** A JSON object string, or "{}" when `json` is empty. */
inline std::string JsonObjectOr(std::string const& json)
{
    return json.empty() ? std::string("{}") : json;
}

/** Canonical body snapshot; the 3.3.5 Lua adapter writes the same string. */
inline std::string BodySnapshot(std::uint32_t map, std::uint32_t instance, std::uint32_t phase, bool alive, std::uint32_t level)
{
    return "body|map=" + std::to_string(map) + "|instance=" + std::to_string(instance) + "|phase=" + std::to_string(phase) +
           "|alive=" + (alive ? std::string("1") : std::string("0")) + "|level=" + std::to_string(level);
}

// ---------- readers ----------------------------------------------------------

struct ReaderCall
{
    std::uint64_t      guid       = 0;
    std::uint32_t      generation = 0;
    std::uint64_t      now_ms     = 0;
    Player*            body       = nullptr;
    std::string const* params     = nullptr;  // JSON object text, "{}" when absent
};

struct ReaderResult
{
    bool        ok = true;
    std::string error;     // when !ok
    std::string json;      // the reader's JSON object; must carry observed_at_ms
    std::string snapshot;  // canonical fence string ("" = none); also inside json
};

using Reader = std::function<ReaderResult(ReaderCall const&)>;

// ---------- leases -----------------------------------------------------------

struct LeaseCall
{
    std::string const* lease_id          = nullptr;
    std::string const* adapter           = nullptr;
    std::uint64_t      guid              = 0;
    std::uint32_t      generation        = 0;
    std::uint64_t      native_generation = 0;
    std::string const* phase             = nullptr;
    std::uint64_t      started_ms        = 0;
    std::uint64_t      expires_at_ms     = 0;
    std::uint64_t      now_ms            = 0;
    Player*            body              = nullptr;
};

/** A phase change (terminal = false) or the lease's terminal. Empty phase = no change. */
struct LeaseOutcome
{
    std::string phase;
    bool        terminal = false;
    std::string reason;
    std::string receipt_json;  // native fields verbatim, JSON object ("" = {})
};

struct AdmitResult
{
    bool        admitted = false;
    std::string native_reason;
    std::string phase = "admitted";
    bool        immediate = false;
    std::optional<LeaseOutcome> outcome;  // e.g. a terminal when native work finished at once
};

struct StepResult
{
    bool        ok = true;
    std::string error;
    std::string data_json;  // JSON object ("" = {})
    std::optional<LeaseOutcome> outcome;
};

class NativeLease
{
public:
    virtual ~NativeLease() = default;
    virtual AdmitResult Admit(LeaseCall const& call, std::string const& paramsJson) = 0;
    virtual StepResult Step(LeaseCall const& /*call*/, std::string const& /*step*/, std::string const& /*paramsJson*/)
    {
        StepResult r;
        r.ok = false;
        r.error = "unknown_step";
        return r;
    }
    virtual std::optional<LeaseOutcome> Poll(LeaseCall const& call) = 0;
    /** Idempotent native cancel/revoke. */
    virtual void Cancel(LeaseCall const& call, std::string const& reason) = 0;
};

struct LeaseAdapterSpec
{
    std::string   reader;           // reader kind recomputed for fence.snapshot ("" = none)
    std::uint64_t grace_ms = 5000;  // Poll may still finish until expires_at_ms + grace
    std::map<std::string, std::vector<std::string>> steps;  // step -> phases it needs (empty = any)
    std::function<std::unique_ptr<NativeLease>()> make;
};

struct BodyState
{
    Player*       body              = nullptr;
    std::uint32_t generation        = 0;
    std::uint64_t native_generation = 0;
    // The same login is between maps (a far teleport: hearth, instance exit, portal). Leases keep their fence and
    // only wait (no Poll, no Step) until it lands; observe and start treat it as unavailable. body is null.
    bool          in_transit        = false;
};

struct LeaseStart
{
    std::string   lease_id;
    std::string   adapter;
    std::string   boot_id;
    std::uint64_t guid       = 0;
    std::uint32_t generation = 0;
    std::optional<std::uint64_t> native_generation;
    std::optional<std::string>   snapshot;
    std::uint64_t expires_at_ms = 0;
    std::string   params_json = "{}";
};

struct ProtocolResult
{
    bool        ok = true;
    std::string error;
    std::string data_json;  // JSON object ("" = none)
};

class SoulProtocol
{
public:
    static constexpr std::size_t   kMaxActiveLeases  = 512;
    static constexpr std::uint64_t kTombstoneKeepMs  = 24ULL * 60ULL * 60ULL * 1000ULL;
    static constexpr std::size_t   kTombstonePruneAt = 4096;

    struct Hooks
    {
        /** The body in world for a low guid, or nullopt. */
        std::function<std::optional<BodyState>(std::uint64_t)> find_body;
        /** Queue one event JSON object for the sidecar. */
        std::function<void(std::string)> emit;
        /** Error log line. */
        std::function<void(std::string const&)> log;
    };

    SoulProtocol() = default;
    SoulProtocol(std::string bootId, Hooks hooks) : boot_id_(std::move(bootId)), hooks_(std::move(hooks)) { }

    void Configure(std::string bootId, Hooks hooks)
    {
        boot_id_ = std::move(bootId);
        hooks_ = std::move(hooks);
    }

    std::string const& BootId() const { return boot_id_; }

    void RegisterReader(std::string kind, Reader reader) { readers_[std::move(kind)] = std::move(reader); }
    void RegisterLeaseAdapter(std::string name, LeaseAdapterSpec spec) { adapters_[std::move(name)] = std::move(spec); }
    bool HasReader(std::string const& kind) const { return readers_.count(kind) != 0; }

    std::size_t Active() const { return leases_.size(); }
    bool Tombstoned(std::string const& id) const { return tombstones_.count(id) != 0; }

    // ----- soul.observe ------------------------------------------------------

    ProtocolResult Observe(std::uint64_t guid, std::uint32_t generation, std::vector<std::string> const& kinds,
                           std::string const& paramsJson, std::uint64_t now)
    {
        if (kinds.empty())
            return Fail("invalid_observe");
        for (std::string const& kind : kinds)
            if (!readers_.count(kind))
                return Fail("unknown_reader");
        std::optional<BodyState> body = Body(guid);
        if (!body || body->in_transit)
            return Fail("actor_unavailable");
        if (body->generation != generation)
            return Fail("stale_generation");
        std::string data = "{";
        bool first = true;
        for (std::string const& kind : kinds)
        {
            ReaderResult r = Read(kind, guid, *body, paramsJson, now);
            if (!r.ok)
                return Fail(r.error.empty() ? "reader_unavailable" : r.error);
            if (!first)
                data += ',';
            first = false;
            data += JsonQuote(kind) + ":" + JsonObjectOr(r.json);
        }
        data += '}';
        ProtocolResult ok;
        ok.data_json = std::move(data);
        return ok;
    }

    // ----- soul.lease.start --------------------------------------------------

    ProtocolResult Start(LeaseStart const& s, std::uint64_t now)
    {
        if (s.lease_id.empty() || s.adapter.empty())
            return Fail("invalid_lease");
        if (tombstones_.count(s.lease_id))
            return Fail("duplicate_lease");
        Tombstone(s.lease_id, std::max(now, s.expires_at_ms) + kTombstoneKeepMs);
        auto spec = adapters_.find(s.adapter);
        if (spec == adapters_.end() || !spec->second.make)
            return Fail("unknown_adapter");
        if (s.boot_id != boot_id_)
            return Fail("stale_boot");
        std::optional<BodyState> body = Body(s.guid);
        if (!body || body->in_transit)
            return Fail("actor_unavailable");
        if (body->generation != s.generation || (s.native_generation && *s.native_generation != body->native_generation))
            return Fail("stale_generation");
        if (s.snapshot)
        {
            if (spec->second.reader.empty() || !readers_.count(spec->second.reader))
                return Fail("snapshot_mismatch");
            ReaderResult r = Read(spec->second.reader, s.guid, *body, s.params_json, now);
            if (!r.ok || r.snapshot != *s.snapshot)
                return Fail("snapshot_mismatch");
        }
        if (now >= s.expires_at_ms)
            return Fail("expired");
        if (leases_.size() >= kMaxActiveLeases)
            return Fail("lease_capacity");

        auto lease = std::make_unique<Lease>();
        lease->id = s.lease_id;
        lease->adapter = s.adapter;
        lease->guid = s.guid;
        lease->generation = s.generation;
        lease->native_generation = body->native_generation;
        lease->fence_native = s.native_generation;
        lease->started_ms = now;
        lease->expires_at_ms = s.expires_at_ms;
        lease->grace_ms = spec->second.grace_ms;
        lease->spec = &spec->second;

        AdmitResult admission;
        try
        {
            lease->native = spec->second.make();
            if (!lease->native)
                return Fail("unknown_adapter");
            LeaseCall call = Call(*lease, body->body, now);
            admission = lease->native->Admit(call, s.params_json);
        }
        catch (std::exception const& e)
        {
            Log("lease " + s.adapter + " admit failed: " + e.what());
            Defer(std::move(lease), "failed", "engine_error", {}, true);
            return Fail("engine_error");
        }
        std::string const reason = admission.native_reason.empty()
            ? std::string(admission.admitted ? "admitted" : "denied") : admission.native_reason;
        if (!admission.admitted)
        {
            Defer(std::move(lease), "denied", reason, admission.outcome ? admission.outcome->receipt_json : std::string(), false);
            ProtocolResult r = Fail("native_denied");
            r.data_json = "{\"admitted\":false,\"native_reason\":" + JsonQuote(reason) + "}";
            return r;
        }
        if (!admission.phase.empty())
            lease->phase = admission.phase;
        ProtocolResult r;
        r.data_json = "{\"admitted\":true,\"native_reason\":" + JsonQuote(reason) +
                      ",\"immediate\":" + (admission.immediate ? "true" : "false") +
                      ",\"phase\":" + JsonQuote(lease->phase) + "}";
        Lease* raw = lease.get();
        leases_[s.lease_id] = std::move(lease);
        if (admission.outcome)
            pending_.push_back(Pending{ raw->id, *admission.outcome, false, nullptr });
        return r;
    }

    // ----- soul.lease.step ---------------------------------------------------

    ProtocolResult Step(std::string const& leaseId, std::string const& step, std::string const& paramsJson,
                        std::uint64_t expiresAtMs, std::uint64_t now)
    {
        auto it = leases_.find(leaseId);
        if (it == leases_.end())
            return Fail(tombstones_.count(leaseId) ? "lease_terminal" : "unknown_lease");
        Lease& lease = *it->second;
        if (now >= expiresAtMs)
            return Fail("expired");
        std::optional<BodyState> body;
        if (char const* err = Fence(lease, body))
        {
            Finish(lease, "revoked", err, {}, true, now);
            return Fail(err);
        }
        if (body->in_transit)
            return Fail("actor_in_transit");
        auto allowed = lease.spec->steps.find(step);
        if (allowed == lease.spec->steps.end())
            return Fail("unknown_step");
        if (!allowed->second.empty())
        {
            bool ok = false;
            for (std::string const& phase : allowed->second)
                ok = ok || phase == lease.phase;
            if (!ok)
            {
                ProtocolResult r = Fail("wrong_phase");
                r.data_json = "{\"phase\":" + JsonQuote(lease.phase) + "}";
                return r;
            }
        }
        StepResult result;
        try
        {
            LeaseCall call = Call(lease, body->body, now);
            result = lease.native->Step(call, step, paramsJson);
        }
        catch (std::exception const& e)
        {
            Log("lease " + lease.adapter + " step " + step + " failed: " + e.what());
            pending_.push_back(Pending{ lease.id, LeaseOutcome{ "failed", true, "engine_error", {} }, true, nullptr });
            return Fail("engine_error");
        }
        if (result.outcome)
            pending_.push_back(Pending{ lease.id, *result.outcome, false, nullptr });
        if (!result.ok)
        {
            ProtocolResult r = Fail(result.error.empty() ? "step_failed" : result.error);
            r.data_json = result.data_json;
            return r;
        }
        ProtocolResult r;
        r.data_json = JsonObjectOr(result.data_json);
        return r;
    }

    // ----- soul.lease.cancel -------------------------------------------------

    ProtocolResult Cancel(std::string const& leaseId, std::string const& reason, std::uint64_t now)
    {
        if (leaseId.empty())
            return Fail("invalid_lease");
        auto it = leases_.find(leaseId);
        if (it == leases_.end())
        {
            // Cancelling a lease that never started keeps it from starting later.
            bool const known = tombstones_.count(leaseId) != 0;
            Tombstone(leaseId, now + kTombstoneKeepMs);
            ProtocolResult r;
            r.data_json = std::string("{\"cancelled\":false,\"state\":") + (known ? "\"terminal\"" : "\"unknown\"") + "}";
            return r;
        }
        Finish(*it->second, "cancelled", reason.substr(0, 200), {}, true, now);
        ProtocolResult r;
        r.data_json = "{\"cancelled\":true}";
        return r;
    }

    /** Emit the lease.updates the last Start/Step produced (after its action.result). */
    void FlushDeferred(std::uint64_t now)
    {
        std::vector<Pending> pending;
        pending.swap(pending_);
        for (Pending& p : pending)
        {
            if (p.orphan)
            {
                EmitUpdate(*p.orphan, p.outcome.phase, true, p.outcome.reason, p.outcome.receipt_json, now);
                if (p.native_cancel && p.orphan->native)
                    SafeCancel(*p.orphan, p.outcome.reason, now);
                continue;
            }
            auto it = leases_.find(p.lease_id);
            if (it != leases_.end())
                Apply(*it->second, p.outcome, now, p.native_cancel);
        }
    }

    /** Engine-owned polling: fences, expiry, adapter Poll. */
    void Tick(std::uint64_t now)
    {
        std::vector<std::string> ids;
        ids.reserve(leases_.size());
        for (auto const& [id, lease] : leases_)
            ids.push_back(id);
        for (std::string const& id : ids)
        {
            auto it = leases_.find(id);
            if (it == leases_.end())
                continue;
            Lease& lease = *it->second;
            std::optional<BodyState> body;
            if (char const* err = Fence(lease, body))
            {
                Finish(lease, "revoked", err, {}, true, now);
                continue;
            }
            if (now >= lease.expires_at_ms + lease.grace_ms)
            {
                Finish(lease, "expired", "expired", {}, true, now);
                continue;
            }
            if (body->in_transit)
                continue;   // a far teleport of the same body: it lands before the lease is looked at again
            std::optional<LeaseOutcome> outcome;
            try
            {
                LeaseCall call = Call(lease, body->body, now);
                outcome = lease.native->Poll(call);
            }
            catch (std::exception const& e)
            {
                Log("lease " + lease.adapter + " poll failed: " + e.what());
                Finish(lease, "failed", "engine_error", {}, true, now);
                continue;
            }
            if (outcome)
                Apply(lease, *outcome, now, false);
        }
        PruneTombstones(now);
    }

private:
    struct Lease
    {
        std::string   id;
        std::string   adapter;
        std::uint64_t guid = 0;
        std::uint32_t generation = 0;
        std::uint64_t native_generation = 0;
        std::optional<std::uint64_t> fence_native;
        std::string   phase = "admitted";
        std::uint64_t started_ms = 0;
        std::uint64_t expires_at_ms = 0;
        std::uint64_t grace_ms = 0;
        LeaseAdapterSpec const* spec = nullptr;
        std::unique_ptr<NativeLease> native;
    };

    struct Pending
    {
        std::string  lease_id;
        LeaseOutcome outcome;
        bool         native_cancel = false;
        std::shared_ptr<Lease> orphan;  // a lease that never became active (denied/failed admission)
    };

    static ProtocolResult Fail(std::string error)
    {
        ProtocolResult r;
        r.ok = false;
        r.error = std::move(error);
        return r;
    }

    static bool IsTerminal(std::string const& phase)
    {
        return phase == "completed" || phase == "failed" || phase == "cancelled" || phase == "expired" ||
               phase == "revoked" || phase == "denied";
    }

    void Log(std::string const& line) const
    {
        if (hooks_.log)
            hooks_.log(line);
    }

    std::optional<BodyState> Body(std::uint64_t guid) const
    {
        return hooks_.find_body ? hooks_.find_body(guid) : std::nullopt;
    }

    ReaderResult Read(std::string const& kind, std::uint64_t guid, BodyState const& body, std::string const& paramsJson,
                      std::uint64_t now) const
    {
        auto it = readers_.find(kind);
        if (it == readers_.end())
        {
            ReaderResult r;
            r.ok = false;
            r.error = "unknown_reader";
            return r;
        }
        ReaderCall call;
        call.guid = guid;
        call.generation = body.generation;
        call.now_ms = now;
        call.body = body.body;
        call.params = &paramsJson;
        try
        {
            return it->second(call);
        }
        catch (std::exception const& e)
        {
            Log("reader " + kind + " failed: " + e.what());
            ReaderResult r;
            r.ok = false;
            r.error = "reader_error";
            return r;
        }
    }

    // Returns an error when the lease's body no longer matches its fence.
    char const* Fence(Lease const& lease, std::optional<BodyState>& body) const
    {
        body = Body(lease.guid);
        if (!body)
            return "actor_unavailable";
        if (body->generation != lease.generation || (lease.fence_native && *lease.fence_native != body->native_generation))
            return "stale_generation";
        return nullptr;
    }

    LeaseCall Call(Lease const& lease, Player* body, std::uint64_t now) const
    {
        LeaseCall call;
        call.lease_id = &lease.id;
        call.adapter = &lease.adapter;
        call.guid = lease.guid;
        call.generation = lease.generation;
        call.native_generation = lease.native_generation;
        call.phase = &lease.phase;
        call.started_ms = lease.started_ms;
        call.expires_at_ms = lease.expires_at_ms;
        call.now_ms = now;
        call.body = body;
        return call;
    }

    void Tombstone(std::string const& id, std::uint64_t keepUntil)
    {
        std::uint64_t& keep = tombstones_[id];
        keep = std::max(keep, keepUntil);
    }

    void PruneTombstones(std::uint64_t now)
    {
        if (tombstones_.size() < kTombstonePruneAt)
            return;
        for (auto it = tombstones_.begin(); it != tombstones_.end();)
        {
            if (it->second < now && !leases_.count(it->first))
                it = tombstones_.erase(it);
            else
                ++it;
        }
    }

    void Defer(std::unique_ptr<Lease> lease, std::string phase, std::string reason, std::string receipt, bool nativeCancel)
    {
        Pending p;
        p.lease_id = lease->id;
        p.outcome = LeaseOutcome{ std::move(phase), true, std::move(reason), std::move(receipt) };
        p.native_cancel = nativeCancel;
        p.orphan = std::shared_ptr<Lease>(std::move(lease));
        pending_.push_back(std::move(p));
    }

    void SafeCancel(Lease& lease, std::string const& reason, std::uint64_t now)
    {
        try
        {
            LeaseCall call = Call(lease, nullptr, now);
            if (std::optional<BodyState> body = Body(lease.guid))
                call.body = body->body;
            lease.native->Cancel(call, reason);
        }
        catch (std::exception const& e)
        {
            Log("lease " + lease.adapter + " cancel failed: " + e.what());
        }
    }

    void Apply(Lease& lease, LeaseOutcome const& outcome, std::uint64_t now, bool nativeCancel)
    {
        if (outcome.terminal)
        {
            if (IsTerminal(outcome.phase))
                Finish(lease, outcome.phase, outcome.reason, outcome.receipt_json, nativeCancel, now);
            else
                Finish(lease, "failed", "invalid_terminal_phase", outcome.receipt_json, true, now);
            return;
        }
        if (outcome.phase.empty() || outcome.phase == lease.phase)
            return;
        lease.phase = outcome.phase;
        EmitUpdate(lease, lease.phase, false, outcome.reason, outcome.receipt_json, now);
    }

    // The single terminal; removes the lease. `lease` is dangling afterwards.
    void Finish(Lease& lease, std::string const& phase, std::string const& reason, std::string const& receipt,
                bool nativeCancel, std::uint64_t now = 0)
    {
        auto it = leases_.find(lease.id);
        if (it == leases_.end())
            return;
        std::unique_ptr<Lease> owned = std::move(it->second);
        leases_.erase(it);
        if (nativeCancel)
            SafeCancel(*owned, reason.empty() ? phase : reason, now);
        owned->phase = phase;
        EmitUpdate(*owned, phase, true, reason, receipt, now);
    }

    void EmitUpdate(Lease const& lease, std::string const& phase, bool terminal, std::string const& reason,
                    std::string const& receipt, std::uint64_t now) const
    {
        if (!hooks_.emit)
            return;
        std::string ev = "{\"kind\":\"lease.update\",\"lease_id\":" + JsonQuote(lease.id) +
                         ",\"adapter\":" + JsonQuote(lease.adapter) + ",\"guid\":" + std::to_string(lease.guid) +
                         ",\"generation\":" + std::to_string(lease.generation) + ",\"phase\":" + JsonQuote(phase) +
                         ",\"terminal\":" + (terminal ? "true" : "false");
        if (!reason.empty())
            ev += ",\"reason\":" + JsonQuote(reason);
        ev += ",\"observed_at_ms\":" + std::to_string(now) + ",\"receipt\":" + JsonObjectOr(receipt) + "}";
        hooks_.emit(std::move(ev));
    }

    std::string boot_id_;
    Hooks       hooks_;
    std::unordered_map<std::string, Reader>           readers_;
    std::unordered_map<std::string, LeaseAdapterSpec> adapters_;
    std::unordered_map<std::string, std::unique_ptr<Lease>> leases_;
    std::unordered_map<std::string, std::uint64_t>    tombstones_;
    std::vector<Pending> pending_;
};

// ---------- generic test adapter: wait ---------------------------------------
// Admits at once and completes after params.ms (default 1000, max 10 min); step
// "extend" {ms} adds time while waiting. No native effect.

namespace detail
{
// Reads a non-negative integer member `key` from a flat JSON object text.
inline std::optional<std::uint64_t> JsonUintMember(std::string const& json, char const* key)
{
    std::string const needle = std::string("\"") + key + "\"";
    std::size_t pos = json.find(needle);
    if (pos == std::string::npos)
        return std::nullopt;
    pos = json.find(':', pos + needle.size());
    if (pos == std::string::npos)
        return std::nullopt;
    ++pos;
    while (pos < json.size() && (json[pos] == ' ' || json[pos] == '\t'))
        ++pos;
    std::uint64_t v = 0;
    bool any = false;
    while (pos < json.size() && json[pos] >= '0' && json[pos] <= '9')
    {
        v = v * 10 + static_cast<std::uint64_t>(json[pos] - '0');
        any = true;
        if (v > (1ULL << 50))
            break;
        ++pos;
    }
    return any ? std::optional<std::uint64_t>(v) : std::nullopt;
}
} // namespace detail

class WaitLease : public NativeLease
{
public:
    static constexpr std::uint64_t kMaxMs = 10ULL * 60ULL * 1000ULL;

    AdmitResult Admit(LeaseCall const& call, std::string const& params) override
    {
        started_ = call.started_ms;
        done_at_ = call.started_ms + std::min<std::uint64_t>(kMaxMs, detail::JsonUintMember(params, "ms").value_or(1000));
        AdmitResult r;
        r.admitted = true;
        r.native_reason = "waiting";
        r.phase = "waiting";
        return r;
    }

    StepResult Step(LeaseCall const& call, std::string const& step, std::string const& params) override
    {
        if (step != "extend")
            return NativeLease::Step(call, step, params);
        done_at_ += std::min<std::uint64_t>(kMaxMs, detail::JsonUintMember(params, "ms").value_or(0));
        StepResult r;
        r.data_json = "{\"done_at_ms\":" + std::to_string(done_at_) + ",\"phase\":\"waiting\"}";
        return r;
    }

    std::optional<LeaseOutcome> Poll(LeaseCall const& call) override
    {
        if (call.now_ms < done_at_)
            return std::nullopt;
        return LeaseOutcome{ "completed", true, {}, "{\"waited_ms\":" + std::to_string(call.now_ms - started_) + "}" };
    }

    void Cancel(LeaseCall const& /*call*/, std::string const& /*reason*/) override { }

    static LeaseAdapterSpec Spec()
    {
        LeaseAdapterSpec spec;
        spec.reader = "body";
        spec.steps = { { "extend", { "waiting" } } };
        spec.make = [] { return std::make_unique<WaitLease>(); };
        return spec;
    }

private:
    std::uint64_t started_ = 0;
    std::uint64_t done_at_ = 0;
};

} // namespace AiSoul
