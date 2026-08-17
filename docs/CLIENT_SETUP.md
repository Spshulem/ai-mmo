# Client-derived server data

AzerothCore requires server-readable DBC, map, vmap, mmap, and camera data. The
operator must extract it locally from a compatible client installation that
they obtained and are permitted to use.

This project does not provide, mirror, recommend, or link to client downloads.
Client binaries, MPQs, extracted files, and generated server data must never be
committed or redistributed with AI MMO.

## Automated extraction

Set the absolute local client path in the ignored `.env` file:

```dotenv
WOW_CLIENT_PATH=/absolute/path/to/your/client
```

The directory must contain `Data/` and the expected client archives. Then run:

```bash
./scripts/setup-playerbots-runtime.sh
./scripts/extract-client.sh all
```

The extractor writes only to the ignored `client-data/` directory.

Individual stages are available for recovery or lower-resource machines:

```bash
./scripts/extract-client.sh base
./scripts/extract-client.sh vmaps
./scripts/extract-client.sh mmaps
```

## Expected result

```text
client-data/
├── Buildings/
├── Cameras/
├── dbc/
├── maps/
├── mmaps/
└── vmaps/
```

Every directory should be nonempty before starting the worldserver. Extraction
may take one to two hours depending on storage and CPU performance.

## Publication boundary

The entire `client-data/` directory is installation-local. So are the source
client, caches, account settings, logs, screenshots containing private data,
and any native-client experiment. Keep them outside Git and outside container
images distributed to others.
