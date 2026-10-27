"""Execute the production patch's loot adapter, not just a substitute callback."""
from pathlib import Path
import subprocess
import tempfile

root = Path(__file__).resolve().parents[1]
patch = (root / "runtime/patches/mod-playerbots-owned-quest-loot-safety.patch").read_text()
added = "\n".join(line[1:] for line in patch.splitlines() if line.startswith("+") and not line.startswith("+++"))
assert "GAI_VALUE" not in added and "SharedValueContext" not in added
adapter = added[added.index("[unit]"):added.index("});") + 1]
source = r'''
#include "AiMmoOwnedQuestTarget.h"
#include <cassert>
#include <vector>
using uint32=uint32_t;
struct Drop { uint32_t itemid, reference; };
struct Loot { std::vector<Drop const*> Entries; };
struct Unit { uint32_t entry; uint32_t GetEntry() const { return entry; }
    uint32_t GetGUID() const { return entry; } };
constexpr int LOOT_CORPSE=1;
Drop wanted{100,0}, unrelated{101,0}, reference{100,44};
Loot first{{&wanted}}, second{{&wanted,&unrelated}}, onlyReference{{&reference}};
struct DropMapValue {
    static Loot const* GetLootTemplate(uint32_t id, int type) {
        assert(type==LOOT_CORPSE);
        return id==81 ? &first : id==82 ? &second : id==83 ? &onlyReference : nullptr;
    }
};
int main() {
    for (uint32_t id : {81,82,83,84}) {
        Unit body{id}; auto* unit=&body;
        auto lookup=ADAPTER;
        for (int n=0;n<1000;++n) {
            assert(lookup(100,id)==(id==81||id==82));
            assert(!lookup(100,id+1));
            assert(!lookup(102,id));
        }
    }
    assert(first.Entries[0]==&wanted && second.Entries.size()==2);
}
'''.replace("ADAPTER", adapter)
with tempfile.TemporaryDirectory(prefix="ai-mmo-loot-adapter-") as temporary:
    path = Path(temporary)
    (path / "test.cpp").write_text(source)
    subprocess.run(["c++", "-std=c++17", "-Wall", "-Wextra", "-Werror",
                    "-I", str(root / "runtime/native"), str(path / "test.cpp"),
                    "-o", str(path / "test")], check=True)
    subprocess.run([str(path / "test")], check=True)
print("PASS: production loot adapter uses only the candidate's native template")
