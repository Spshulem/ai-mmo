# Native macOS client with WoWee

[WoWee](https://github.com/Kelsidavis/WoWee) is an independent, native macOS
client. AI MMO does not distribute WoWee, Blizzard client binaries, MPQs, or
extracted game data. Obtain WoWee from its official release page and supply
assets from a legally obtained, compatible World of Warcraft 3.3.5a client.

WoWee is optional. The original 3.3.5a client remains supported.

## Prepare the client

1. Download a signed release from the official WoWee repository.
2. Use WoWee Asset Extractor to extract a compatible 3.3.5a client into
   WoWee's data directory.
3. Confirm the WotLK manifest exists:

   ```text
   ~/Library/Application Support/Wowee/Data/expansions/wotlk/manifest.json
   ```

   WoWee may use a symlink to store this data on another volume. Pass the data
   directory itself to the installer; either path is acceptable.

## Install AIRTSHud

From this repository:

```bash
./addons/AIRTSHud/install.sh "$HOME/Library/Application Support/Wowee/Data"
```

The installer copies only the open-source addon into:

```text
Data/expansions/wotlk/interface/addons/AIRTSHud
```

AIRTSHud is optional. The Playerbot soul and conversation systems work without
the RTS addon.

## Connect to a server

Start WoWee, add a WotLK server profile on the login screen, and enter the
server's authentication host and port. For a remote private server, connect the
Mac to the same private network or VPN first. Do not commit a private address,
account name, or password to this repository.

Select the extracted WotLK assets when prompted, then log in with an account
created by the server operator.

## Smoke test

After entering the world:

1. Confirm normal movement, chat, combat, and audio.
2. Whisper a mapped Playerbot and verify a contextual soul response.
3. Group with Playerbots and verify follow, role, queue, and dungeon behavior.
4. Run `/airts` to toggle AIRTSHud.
5. Run `.rts solo 1 normal` to start a solo match; the HUD should become visible
   only while a match or explicit preview is active.
6. Run `.rts surrender` and confirm the match and HUD clean up.

Keep a known-working client available until every gate passes. WoWee is a
separate project with its own compatibility matrix and release cadence.
