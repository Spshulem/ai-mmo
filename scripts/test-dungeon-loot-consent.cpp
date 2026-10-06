#include "../runtime/native/AiMmoDungeonLootConsent.h"
#include <cassert>
#include <thread>
using namespace AiMmoDungeonLoot;
std::string Id(unsigned n){auto s=std::to_string(n);return "00000000-0000-4000-8000-"+std::string(12-s.size(),'0')+s;}
Request Fixture(){Request r;r.lease=Id(100);r.boot=Id(1);r.encounter=Id(2);r.dispatch=Id(3);
 r.defeatLease=Id(4);r.action=Id(5);r.body=101;r.map=36;r.instance=44;r.group=55;r.phase=r.targetPhase=1;
 r.entry=644;r.item=118;r.count=2;r.method=3;r.nativeGeneration=22;r.target=0xf130000284000064ULL;
 r.defeatAt=1000;r.expires=31000;r.roster={{101,102,103,104,105}};return r;}
bool Response(Request const& r,std::string response,bool slow=false){
 int listener=socket(AF_INET,SOCK_STREAM,0);assert(listener>=0);
 sockaddr_in address{};address.sin_family=AF_INET;address.sin_addr.s_addr=htonl(INADDR_LOOPBACK);
 assert(bind(listener,reinterpret_cast<sockaddr*>(&address),sizeof(address))==0);assert(listen(listener,1)==0);
 socklen_t size=sizeof(address);assert(getsockname(listener,reinterpret_cast<sockaddr*>(&address),&size)==0);
 auto port=std::to_string(ntohs(address.sin_port));setenv("AI_MMO_SOUL_NATIVE_CONSENT_PORT",port.c_str(),1);
 std::thread server([&]{int client=accept(listener,nullptr,nullptr);assert(client>=0);
#ifdef SO_NOSIGPIPE
 int noSignal=1;setsockopt(client,SOL_SOCKET,SO_NOSIGPIPE,&noSignal,sizeof(noSignal));
#endif
 std::string request;char buffer[2048];
 while(request.find(Wire(r)+"\"}")==std::string::npos){auto n=recv(client,buffer,sizeof(buffer),0);assert(n>0);request.append(buffer,size_t(n));}
 assert(request.find("POST /soul/life/dungeon-loot/native-current HTTP/1.1\r\n")==0);
 assert(request.find("\"character_guid\":101")!=std::string::npos);
 if(slow)std::this_thread::sleep_for(std::chrono::milliseconds(100));
#ifdef MSG_NOSIGNAL
 send(client,response.data(),response.size(),MSG_NOSIGNAL);
#else
 send(client,response.data(),response.size(),0);
#endif
 close(client);});
 auto start=std::chrono::steady_clock::now();bool permitted=PersistedCurrent(r);
 auto elapsed=std::chrono::steady_clock::now()-start;
 assert(elapsed<std::chrono::milliseconds(150));server.join();close(listener);return permitted;
}
int main(){auto r=Fixture();Request decoded;
 assert(Decode(Wire(r),101,1001,[](uint32_t){return true;},decoded)&&decoded==r);
 unsetenv("AI_MMO_SOUL_NATIVE_CONSENT_IPV4");assert(!PersistedCurrent(r));
 setenv("AI_MMO_SOUL_NATIVE_CONSENT_IPV4","127.0.0.1",1);
 setenv("AI_MMO_SIDECAR_TOKEN","synthetic-native-consent-fixture",1);
 auto yes=std::string("HTTP/1.1 200 OK\r\nConnection: close\r\n\r\n{\"current\":true,\"native_execution_observed\":false}");
 assert(Response(r,yes));
 assert(!Response(r,"HTTP/1.1 200 OK\r\n\r\n{\"current\":false,\"native_execution_observed\":false}"));
 assert(!Response(r,"HTTP/1.1 403 Forbidden\r\n\r\n{}"));
 assert(!Response(r,yes+"truncated-or-extra"));
 assert(!Response(r,yes,true));
 setenv("AI_MMO_SOUL_NATIVE_CONSENT_IPV4","198.51.100.10",1);assert(!PersistedCurrent(r));
 setenv("AI_MMO_SOUL_NATIVE_CONSENT_IPV4","sidecar.invalid",1);assert(!PersistedCurrent(r));
 setenv("AI_MMO_SOUL_NATIVE_CONSENT_IPV4","127.0.0.1",1);
 setenv("AI_MMO_SIDECAR_TOKEN","bad\r\nheader",1);assert(!PersistedCurrent(r));
}
