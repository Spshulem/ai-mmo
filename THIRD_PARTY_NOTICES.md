# Third-party notices

AI MMO is original integration code built to work with separately obtained
open-source projects. The setup script clones exact revisions instead of
vendoring them into this repository.

| Component | Upstream | Pinned revision | License at the pinned revision |
| --- | --- | --- | --- |
| Playerbot AzerothCore fork | `mod-playerbots/azerothcore-wotlk` | `3258e4c78284076445843fd85e21e506dc10dd38` | GNU GPL v2 or later file notices |
| mod-playerbots | `mod-playerbots/mod-playerbots` | `da3237fa78549685c2531a5723503883da1b45b1` | GNU AGPL v3 or later notices on covered files |
| Eluna/ALE module | `azerothcore/mod-eluna` | `7a6ec6e870973a5e1804216f524f05408ccb27b8` | GNU GPL v3 family notices |
| Auction-house bot module | `azerothcore/mod-ahbot` | `a680cc1c98290713e9b3d3289544af78e5186dc1` | GPL/AGPL notices on covered files |

The authoritative URLs and revisions are recorded in
`runtime/playerbots.lock`. Runtime patches in `runtime/patches/` retain the
upstream licensing of the files they modify. Preserve upstream copyright,
license, source-offer, and modification notices when redistributing a modified
source tree or binary.

JavaScript dependencies and their resolved versions are recorded in
`sidecar/package.json` and `sidecar/bun.lock`. Their own licenses continue to
apply.

No Blizzard Entertainment client software, server software, artwork, audio,
font, model, map, database extract, or other game asset is included or licensed
by this repository.

World of Warcraft and Warcraft are trademarks of Blizzard Entertainment. Their
use in documentation is descriptive only. AI MMO is not affiliated with,
endorsed by, or sponsored by Blizzard Entertainment.
