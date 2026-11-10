// SPDX-License-Identifier: GPL-2.0-or-later
// AiSoulHttpClient - non-blocking HTTP worker client for the AI MMO sidecar.
//
// Holds zero TrinityCore game state and includes zero game headers so it can be
// compiled and syntax-checked standalone. Map threads and the world thread only
// push/pop small value structs under a mutex; all socket resolution, connect,
// write, and read work runs on a single background worker thread with a hard
// per-request deadline.

#pragma once

#include <boost/asio/io_context.hpp>

#include <atomic>
#include <cstdint>
#include <string>

namespace AiSoul
{

struct SidecarEndpoint
{
    std::string   host       = "127.0.0.1";
    std::uint16_t port       = 8788;
    std::string   token;
    std::uint32_t timeout_ms = 12000;
};

struct HttpResult
{
    bool        transport_ok = false;
    unsigned    status_code  = 0;
    std::string body;
    std::string error;
};

// Parses "http://host:port[/...]" or "host:port" into host + port. Returns
// false if empty, non-HTTP scheme, or port out of range.
bool ParseSidecarUrl(std::string const& rawUrl, std::string& hostOut, std::uint16_t& portOut);

// Sanitizes a reply string for safe Classic 1.60 WoW chat rendering (strips
// control characters and the '|' escape byte, normalizes curly quotes/dashes,
// removes 4-byte emoji code points, and trims to maxBytes on a UTF-8 boundary).
std::string SanitizeWoWChatLine(std::string const& raw, std::size_t maxBytes = 250);

class HttpClient
{
public:
    HttpResult Request(SidecarEndpoint const& ep,
                       std::string const& method,
                       std::string const& path,
                       std::string const& jsonBody);

    void Cancel();

private:
    boost::asio::io_context ioc_;
    std::atomic<bool>       cancelled_{false};
};

} // namespace AiSoul
