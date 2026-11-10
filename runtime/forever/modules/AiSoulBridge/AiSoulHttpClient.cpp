// SPDX-License-Identifier: GPL-2.0-or-later

#include "AiSoulHttpClient.h"

#include <boost/asio/ip/tcp.hpp>
#include <boost/beast/core/flat_buffer.hpp>
#include <boost/beast/core/tcp_stream.hpp>
#include <boost/beast/http/read.hpp>
#include <boost/beast/http/string_body.hpp>
#include <boost/beast/http/write.hpp>

#include <algorithm>
#include <cctype>
#include <chrono>
#include <string_view>

namespace AiSoul
{

namespace beast = boost::beast;
namespace http  = boost::beast::http;
using tcp       = boost::asio::ip::tcp;

namespace
{

std::string Trim(std::string s)
{
    auto const notSpace = [](unsigned char ch) { return !std::isspace(ch); };
    s.erase(s.begin(), std::find_if(s.begin(), s.end(), notSpace));
    s.erase(std::find_if(s.rbegin(), s.rend(), notSpace).base(), s.end());
    return s;
}

} // namespace

bool ParseSidecarUrl(std::string const& rawUrl, std::string& hostOut, std::uint16_t& portOut)
{
    std::string s = Trim(rawUrl);
    if (s.empty())
        return false;

    if (s.rfind("https://", 0) == 0)
        return false; // Sidecar internal traffic uses plain HTTP on loopback / internal Docker bridge.

    if (s.rfind("http://", 0) == 0)
        s.erase(0, 7);

    if (std::size_t const slash = s.find('/'); slash != std::string::npos)
        s.erase(slash);

    if (s.empty())
        return false;

    std::string host = s;
    std::uint16_t port = portOut ? portOut : 8788;

    if (s.front() == '[')
    {
        std::size_t const closeBracket = s.find(']');
        if (closeBracket == std::string::npos)
            return false;
        host = s.substr(1, closeBracket - 1);
        if (closeBracket + 1 < s.size())
        {
            if (s[closeBracket + 1] != ':')
                return false;
            std::string const portStr = s.substr(closeBracket + 2);
            if (portStr.empty())
                return false;
            unsigned long parsed = 0;
            try { parsed = std::stoul(portStr); }
            catch (...) { return false; }
            if (parsed == 0 || parsed > 65535)
                return false;
            port = static_cast<std::uint16_t>(parsed);
        }
    }
    else if (std::size_t const colon = s.rfind(':'); colon != std::string::npos)
    {
        host = s.substr(0, colon);
        std::string const portStr = s.substr(colon + 1);
        if (host.empty() || portStr.empty())
            return false;
        for (char c : portStr)
            if (c < '0' || c > '9')
                return false;
        unsigned long parsed = 0;
        try { parsed = std::stoul(portStr); }
        catch (...) { return false; }
        if (parsed == 0 || parsed > 65535)
            return false;
        port = static_cast<std::uint16_t>(parsed);
    }

    if (host.empty())
        return false;

    hostOut = host;
    portOut = port;
    return true;
}

std::string SanitizeWoWChatLine(std::string const& raw, std::size_t maxBytes)
{
    std::string out;
    out.reserve(raw.size());
    std::size_t i = 0;
    while (i < raw.size())
    {
        unsigned char const b = static_cast<unsigned char>(raw[i]);
        if (b < 0x80)
        {
            if (b == '|')
            {
                ++i;
                continue;
            }
            if (b == '\r' || b == '\n')
                break;
            if (b < 0x20 || b == 0x7F)
                out += ' ';
            else
                out += static_cast<char>(b);
            ++i;
            continue;
        }

        std::size_t const len = (b & 0xE0) == 0xC0 ? 2 : (b & 0xF0) == 0xE0 ? 3 : (b & 0xF8) == 0xF0 ? 4 : 1;
        if (i + len > raw.size())
            break;
        bool valid = len > 1;
        for (std::size_t k = 1; valid && k < len; ++k)
            valid = (static_cast<unsigned char>(raw[i + k]) & 0xC0) == 0x80;
        if (!valid)
        {
            ++i;
            continue;
        }
        if (len == 2)
        {
            out.append(raw, i, 2);
        }
        else if (len == 3)
        {
            std::uint32_t const cp = (std::uint32_t(b & 0x0F) << 12)
                                   | (std::uint32_t(raw[i + 1] & 0x3F) << 6)
                                   | std::uint32_t(raw[i + 2] & 0x3F);
            if (cp == 0x2018 || cp == 0x2019)
                out += '\'';
            else if (cp == 0x201C || cp == 0x201D)
                out += '"';
            else if (cp == 0x2013 || cp == 0x2014)
                out += '-';
            else if (cp == 0x2026)
                out += "...";
            else if (cp < 0x2000)
                out.append(raw, i, 3);
        }
        // 4-byte emoji are dropped (Classic font lacks glyphs).
        i += len;
    }

    out = Trim(out);
    if (out.size() > maxBytes)
    {
        std::size_t cut = maxBytes;
        while (cut > 0 && (static_cast<unsigned char>(out[cut]) & 0xC0) == 0x80)
            --cut;
        if (std::size_t const sp = out.rfind(' ', cut); sp != std::string::npos && sp > maxBytes / 2)
            cut = sp;
        out = Trim(out.substr(0, cut));
    }
    return out;
}

HttpResult HttpClient::Request(SidecarEndpoint const& ep,
                               std::string const& method,
                               std::string const& path,
                               std::string const& jsonBody)
{
    HttpResult out;
    ioc_.restart();
    if (cancelled_.load(std::memory_order_acquire))
    {
        out.error = "cancelled";
        return out;
    }

    tcp::resolver resolver(ioc_);
    beast::tcp_stream stream(ioc_);
    beast::flat_buffer buffer;
    http::response<http::string_body> res;

    http::verb const verb = (method == "GET") ? http::verb::get : http::verb::post;
    http::request<http::string_body> req{verb, path, 11};
    req.set(http::field::host, ep.host + ":" + std::to_string(ep.port));
    req.set(http::field::user_agent, "ai-mmo-forever-bridge/1.0");
    req.set(http::field::connection, "close");
    if (!ep.token.empty())
        req.set(http::field::authorization, "Bearer " + ep.token);
    if (verb != http::verb::get)
    {
        req.set(http::field::content_type, "application/json");
        req.body() = jsonBody;
        req.prepare_payload();
    }

    beast::error_code result;
    char const* stage = "resolve";
    stream.expires_after(std::chrono::milliseconds(ep.timeout_ms));

    resolver.async_resolve(ep.host, std::to_string(ep.port),
        [&](beast::error_code ec, tcp::resolver::results_type results)
        {
            if (ec) { result = ec; return; }
            stage = "connect";
            stream.async_connect(results,
                [&](beast::error_code ec2, tcp::endpoint const&)
                {
                    if (ec2) { result = ec2; return; }
                    stage = "write";
                    http::async_write(stream, req,
                        [&](beast::error_code ec3, std::size_t)
                        {
                            if (ec3) { result = ec3; return; }
                            stage = "read";
                            http::async_read(stream, buffer, res,
                                [&](beast::error_code ec4, std::size_t)
                                {
                                    result = ec4;
                                    if (!ec4)
                                        stage = "done";
                                });
                        });
                });
        });

    ioc_.run();

    beast::error_code ignored;
    stream.socket().shutdown(tcp::socket::shutdown_both, ignored);

    if (result || std::string_view(stage) != "done")
    {
        out.error = std::string(stage) + ": " + (result ? result.message() : std::string("cancelled"));
        return out;
    }

    out.transport_ok = true;
    out.status_code  = res.result_int();
    out.body         = std::move(res.body());
    return out;
}

void HttpClient::Cancel()
{
    cancelled_.store(true, std::memory_order_release);
    ioc_.stop();
}

} // namespace AiSoul
