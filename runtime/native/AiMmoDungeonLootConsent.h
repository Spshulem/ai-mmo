#pragma once
#include "AiMmoDungeonLoot.h"
#include <arpa/inet.h>
#include <chrono>
#include <cstdlib>
#include <fcntl.h>
#include <iomanip>
#include <poll.h>
#include <sstream>
#include <sys/socket.h>
#include <unistd.h>
#include <cerrno>

namespace AiMmoDungeonLoot
{
inline std::string Wire(Request const& r)
{
    std::ostringstream out;
    out<<"loot1|"<<r.lease<<'|'<<r.boot<<'|'<<r.encounter<<'|'<<r.dispatch<<'|'<<r.defeatLease<<'|'<<r.action
       <<'|'<<r.body<<'|'<<r.map<<'|'<<r.instance<<'|'<<r.group<<'|'<<r.phase<<'|'<<r.targetPhase<<'|'<<r.entry
       <<'|'<<r.item<<'|'<<r.count<<'|'<<r.slot<<'|'<<r.method<<'|'<<r.nativeGeneration<<'|'<<r.actorGeneration
       <<'|'<<std::hex<<std::setfill('0')<<std::setw(16)<<r.target<<std::dec<<'|'<<r.defeatAt<<'|'<<r.expires<<"|ordinary|own|";
    for(unsigned i=0;i<5;++i){if(i)out<<';';out<<r.roster[i];}
    return out.str();
}
// No DNS, redirects, shell, retry, cached permission or unbounded reads. Only
// the configured private sidecar address is permitted. Missing configuration,
// token, timeout, partial response and denial all fail closed without logging
// credentials. The owner rechecks its exact physical scope after this call.
inline bool PersistedCurrent(Request const& r)
{
    auto* ip=std::getenv("AI_MMO_SOUL_NATIVE_CONSENT_IPV4");
    auto* token=std::getenv("AI_MMO_SIDECAR_TOKEN");
    auto* portText=std::getenv("AI_MMO_SOUL_NATIVE_CONSENT_PORT");
    if(!ip||!token)return false;
    std::string secret(token);if(secret.size()<16||secret.size()>512)return false;
    for(unsigned char ch:secret)if(ch<33||ch>126)return false;
    sockaddr_in address{};address.sin_family=AF_INET;
    if(inet_pton(AF_INET,ip,&address.sin_addr)!=1)return false;
    auto host=ntohl(address.sin_addr.s_addr);
    if((host>>24)!=127&&(host>>24)!=10&&(host>>20)!=0xac1&&(host>>16)!=0xc0a8)return false;
    uint64_t port=8787;
    if(portText&&!AiMmoDungeonEncounterTransport::Decimal(portText,65535,port))return false;
    address.sin_port=htons(uint16_t(port));
    auto wire=Wire(r);Request decoded;
    if(!Decode(wire,r.body,r.defeatAt,[](uint32_t){return true;},decoded)||!(decoded==r))return false;
    std::string body="{\"boot_id\":\""+r.boot+"\",\"character_guid\":"+std::to_string(r.body)+
        ",\"lease_id\":\""+r.lease+"\",\"wire\":\""+wire+"\"}";
    std::string request="POST /soul/life/dungeon-loot/native-current HTTP/1.1\r\nHost: "+std::string(ip)+
        "\r\nAuthorization: Bearer "+secret+"\r\nContent-Type: application/json\r\nConnection: close\r\nContent-Length: "+
        std::to_string(body.size())+"\r\n\r\n"+body;
    struct OwnedSocket{int fd;~OwnedSocket(){if(fd>=0)close(fd);}} socket{::socket(AF_INET,SOCK_STREAM,0)};
    if(socket.fd<0||fcntl(socket.fd,F_SETFL,O_NONBLOCK)<0)return false;
#ifdef SO_NOSIGPIPE
    int noSignal=1;if(setsockopt(socket.fd,SOL_SOCKET,SO_NOSIGPIPE,&noSignal,sizeof(noSignal)))return false;
#endif
    using Clock=std::chrono::steady_clock;
    const auto deadline=Clock::now()+std::chrono::milliseconds(50);
    auto wait=[&](short events){
        for(;;){auto left=std::chrono::duration_cast<std::chrono::milliseconds>(deadline-Clock::now()).count();
            if(left<=0)return false;
            pollfd item{socket.fd,events,0};auto result=poll(&item,1,int(left));
            if(result<0&&errno==EINTR)continue;
            return result>0&&!(item.revents&POLLNVAL)&&bool(item.revents&(events|POLLHUP|POLLERR));}
    };
    if(connect(socket.fd,reinterpret_cast<sockaddr*>(&address),sizeof(address))<0){
        if(errno!=EINPROGRESS||!wait(POLLOUT))return false;
        int error=0;socklen_t size=sizeof(error);
        if(getsockopt(socket.fd,SOL_SOCKET,SO_ERROR,&error,&size)||error)return false;
    }
    size_t sent=0;
    while(sent<request.size()){
        if(!wait(POLLOUT))return false;
#ifdef MSG_NOSIGNAL
        auto n=send(socket.fd,request.data()+sent,request.size()-sent,MSG_NOSIGNAL);
#else
        auto n=send(socket.fd,request.data()+sent,request.size()-sent,0);
#endif
        if(n<0&&(errno==EINTR||errno==EAGAIN||errno==EWOULDBLOCK))continue;
        if(n<=0)return false;
        sent+=size_t(n);
    }
    std::string response;char buffer[1024];
    for(;;){
        if(!wait(POLLIN))return false;
        auto n=recv(socket.fd,buffer,sizeof(buffer),0);
        if(n<0&&(errno==EINTR||errno==EAGAIN||errno==EWOULDBLOCK))continue;
        if(n<0)return false;
        if(n==0)break;
        response.append(buffer,size_t(n));if(response.size()>4096)return false;
    }
    if(Clock::now()>=deadline||response.compare(0,13,"HTTP/1.1 200 ")!=0)return false;
    auto separator=response.find("\r\n\r\n");
    return separator!=std::string::npos&&response.substr(separator+4)==
        "{\"current\":true,\"native_execution_observed\":false}";
}
}
