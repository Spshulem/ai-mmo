#!/usr/bin/env python3
"""Compile the bot-only LFG proposal gate against policy fixtures."""
from pathlib import Path
import os
import subprocess
import tempfile

root = Path(__file__).resolve().parents[1]
patch = (root / "runtime/patches/mod-playerbots-autonomous-lfg-proposals.patch").read_text()
setup = (root / "scripts/setup-playerbots-runtime.sh").read_text()
compose = (root / "runtime/docker-compose.override.yml").read_text()

assert '#include <cstdlib>' in patch
assert '#include <cstring>' in patch
assert 'AI_MMO_ALLOW_BOT_ONLY_LFG' in patch
assert 'liveBotCount == MAXGROUPSIZE' in patch
assert 'guid.IsEmpty()' in patch
assert '!player || !player->IsInWorld()' in patch
assert 'An autonomous realm may legitimately form a native LFG party' in setup
assert 'AI_MMO_ALLOW_BOT_ONLY_LFG: "${AI_MMO_ALLOW_BOT_ONLY_LFG:-1}"' in compose

body = r'''
#include <cassert>
#include <cstdlib>
#include <cstring>
constexpr unsigned MAXGROUPSIZE = 5;
struct Candidate { bool empty=false, group=false, player=true, world=true, bot=true, human=false; };
bool allow(Candidate const* values, unsigned count) {
 bool nonBotFound=false; unsigned liveBotCount=0;
 for(unsigned i=0;i<count;++i){
  Candidate const& candidate=values[i];
  if(candidate.empty) continue;
  if(candidate.group || (candidate.player && !candidate.bot)){nonBotFound=true;break;}
  if(!candidate.player || !candidate.world || !candidate.bot) return false;
  ++liveBotCount;
 }
 if(nonBotFound) return true;
 char const* enabled=std::getenv("AI_MMO_ALLOW_BOT_ONLY_LFG");
 return enabled && std::strcmp(enabled,"1")==0 && liveBotCount==MAXGROUPSIZE;
}
int main(){
 Candidate five[5];
 unsetenv("AI_MMO_ALLOW_BOT_ONLY_LFG"); assert(!allow(five,5));
 setenv("AI_MMO_ALLOW_BOT_ONLY_LFG","0",1); assert(!allow(five,5));
 setenv("AI_MMO_ALLOW_BOT_ONLY_LFG","1",1); assert(allow(five,5));
 Candidate four[5]; four[4].empty=true; assert(!allow(four,5));
 Candidate stale[5]; stale[2].world=false; assert(!allow(stale,5));
 Candidate missing[5]; missing[1].player=false; assert(!allow(missing,5));
 Candidate human[5]; human[3].bot=false; human[3].human=true; assert(allow(human,5));
 Candidate group[5]; group[0].group=true; assert(allow(group,5));
}
'''

with tempfile.TemporaryDirectory(prefix="aimmo-bot-only-lfg-") as directory:
    source = Path(directory) / "test.cpp"
    binary = Path(directory) / "test"
    source.write_text(body)
    subprocess.run(["c++", "-std=c++17", "-Wall", "-Wextra", "-Werror", str(source), "-o", str(binary)], check=True)
    subprocess.run([str(binary)], check=True, env=dict(os.environ))

print("PASS bot-only LFG proposals remain opt-in, exact-size and live-session bounded")
