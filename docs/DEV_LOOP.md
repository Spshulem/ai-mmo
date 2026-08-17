# Dev Loop

Hybrid setup: **Docker for runtime, native build for core hacking.**

## Docker (default — fast iteration on Lua/SQL/modules)

```bash
cd azerothcore
docker compose up -d ac-database
docker compose up -d ac-worldserver ac-authserver
```

Iterating on Lua: edit `lua/scripts/*.lua`, then in the worldserver console:

```
reload eluna
```

Iterating on SQL: drop a `.sql` file in `sql/world/`, run our helper:

```bash
./scripts/apply-sql.sh
```

Iterating on a module: bind-mount `modules/` into the container, rebuild via `docker compose exec ac-worldserver bash -c "cd /azerothcore/build && make -j"`.

## Native build (for C++ debugging)

Apple Silicon notes:

- AzerothCore master supports ARM64 macOS but expects Homebrew dependencies.
- MySQL 8 client libs, OpenSSL@3, Boost, ZLib via brew.

```bash
brew install cmake mysql openssl@3 boost zlib readline gettext
cd azerothcore
mkdir build && cd build
cmake .. \
  -DCMAKE_INSTALL_PREFIX=$PWD/../env/dist \
  -DTOOLS_BUILD=all \
  -DSCRIPTS=static \
  -DMODULES=static \
  -DOPENSSL_ROOT_DIR=$(brew --prefix openssl@3)
make -j$(sysctl -n hw.ncpu)
make install
```

Then point `lldb` / Xcode at `env/dist/bin/worldserver`.

The native build's main job is to produce the **extractor tools** (`mapextractor`, `vmap4extractor`, `vmap4assembler`, `mmaps_generator`) that read your local WoW client. After client extraction, you can run the server entirely from Docker.

## When to use which

| Task | Use |
|---|---|
| Tweak NPC dialog (Lua) | Docker — `reload eluna` |
| Add a quest (SQL) | Docker — `apply-sql.sh` |
| Write a new module (C++) | Docker — bind-mount + container rebuild |
| Step through worldserver in a debugger | Native build + lldb |
| Extract client data | Native build (one-time) |
| Profile a hot path | Native build with `-DCMAKE_BUILD_TYPE=RelWithDebInfo` |
