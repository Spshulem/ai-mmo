# modules/

Custom AzerothCore C++ modules.

AzerothCore looks for modules under `azerothcore/modules/`. We keep ours here and symlink (or bind-mount) them in. Each module is a folder with a `CMakeLists.txt`, a `src/` directory, and optionally `data/sql/` for module-owned SQL.

## Adding a new module

```bash
mkdir -p modules/mod-ai-npc/{src,data/sql/world}
# write CMakeLists.txt + Loader.cpp + your script
ln -s <project-root>/modules/mod-ai-npc \
      <project-root>/azerothcore/modules/mod-ai-npc
```

Rebuild (Docker):

```bash
docker compose exec ac-worldserver bash -c "cd /azerothcore/build && cmake .. && make -j && make install"
docker compose restart ac-worldserver
```

## When to write a module vs. an Eluna script

Start in `lua/scripts/`. Promote to a module when:

- You need to hook something Eluna doesn't expose.
- You're hitting Lua-call performance limits (rare for chat hooks; common for spell-tick hooks).
- The behavior should ship as a redistributable feature (named module, versioned, documented).
