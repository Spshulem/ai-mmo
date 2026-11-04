# SPDX-License-Identifier: GPL-2.0-or-later
# WoW Forever + Karrz PlayerbotV2 + AI MMO AiSoulBridge multi-stage build.
#
# Prerequisite: stage the external source tree first via:
#   ./scripts/setup-forever-runtime.sh --apply
# Then build using the staged source directory as the Docker build context.

ARG UBUNTU_VERSION=24.04

############################ build ############################
FROM ubuntu:${UBUNTU_VERSION} AS build

ARG DEBIAN_FRONTEND=noninteractive
RUN apt-get update && apt-get install -y --no-install-recommends \
        ca-certificates git cmake ninja-build make gcc g++ clang \
        libmysqlclient-dev libssl-dev libbz2-dev libreadline-dev libncurses-dev libboost-all-dev \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /src/TrinityCore
COPY . /src/TrinityCore

# Verify that setup-forever-runtime.sh staged AiSoulBridge and the PlayerbotV2 Soul hooks.
RUN test -f /src/TrinityCore/src/modules/AiSoulBridge/CMakeLists.txt \
    && grep -q "PLAYERBOT_V2_SOUL_HOOKS" /src/TrinityCore/src/modules/PlayerbotV2/Bot/BotChatReactor.h

# Allow CascLib extractors to read CASC archives from a read-only bind mount.
RUN if ! grep -q "errno == EROFS" /src/TrinityCore/dep/CascLib/src/common/FileStream.cpp; then \
      sed -i 's|handle = open(szFileName, oflag \| O_LARGEFILE);|handle = open(szFileName, oflag \| O_LARGEFILE);\n        if(handle == -1 \&\& oflag == O_RDWR \&\& (errno == EROFS \|\| errno == EACCES))\n            handle = open(szFileName, O_RDONLY \| O_LARGEFILE);|' \
        /src/TrinityCore/dep/CascLib/src/common/FileStream.cpp; \
    fi

ARG BUILD_JOBS=4
ARG TOOLS=0
WORKDIR /src/TrinityCore/build
RUN cmake -G Ninja .. \
        -DCMAKE_BUILD_TYPE=Release \
        -DCMAKE_INSTALL_PREFIX=/opt/trinitycore \
        -DBUILD_PLAYERBOT_V2=1 \
        -DBUILD_AI_SOUL_BRIDGE=1 \
        -DCOPY_CONF=1 \
        -DTOOLS=${TOOLS} \
        -DWITH_WARNINGS=0 \
    && ninja -j"${BUILD_JOBS}" \
    && ninja install

############################ database release ############################
FROM ubuntu:${UBUNTU_VERSION} AS tdb

ARG DEBIAN_FRONTEND=noninteractive
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl p7zip-full \
    && rm -rf /var/lib/apt/lists/*

ARG TDB_URL=https://github.com/advocaite/TrinityCore/releases/download/forever-tdb-2026-10-14/TDB_full_forever_2026_10_14.7z
WORKDIR /tdb
RUN curl -fL --retry 3 -o tdb.7z "${TDB_URL}" \
    && 7z e -y tdb.7z '*.sql' -r \
    && rm tdb.7z \
    && sed -i -E 's#/\*!50013 DEFINER=`[^`]*`@`[^`]*` SQL SECURITY DEFINER \*/##' /tdb/*.sql

############################ runtime ############################
FROM ubuntu:${UBUNTU_VERSION}

ARG DEBIAN_FRONTEND=noninteractive
RUN apt-get update && apt-get install -y --no-install-recommends \
        ca-certificates tzdata mysql-client \
        libmysqlclient21 libssl3t64 libbz2-1.0 libreadline8t64 libncurses6 \
        libboost-filesystem1.83.0 libboost-program-options1.83.0 libboost-regex1.83.0 \
        libboost-locale1.83.0 libboost-thread1.83.0 libboost-iostreams1.83.0 \
    && rm -rf /var/lib/apt/lists/*

COPY --from=build /opt/trinitycore /opt/trinitycore
COPY --from=build /src/TrinityCore/sql /src/TrinityCore/sql
COPY --from=tdb /tdb/ /opt/trinitycore/bin/
COPY --from=build /src/TrinityCore/docker/forever-entrypoint.sh /usr/local/bin/forever-entrypoint.sh
RUN chmod +x /usr/local/bin/forever-entrypoint.sh \
    && mkdir -p /opt/trinitycore/data /opt/trinitycore/logs /opt/trinitycore/certs /opt/trinitycore/overrides

ENV LD_LIBRARY_PATH=/opt/trinitycore/lib
WORKDIR /opt/trinitycore/bin
ENTRYPOINT ["/usr/local/bin/forever-entrypoint.sh"]
CMD ["worldserver"]
