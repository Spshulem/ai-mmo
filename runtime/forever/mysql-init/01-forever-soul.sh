#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-2.0-or-later
# Initializes TrinityCore Forever + PlayerbotV2 + AI MMO schemas on first MySQL boot.
set -euo pipefail

DB_USER_NAME="${DB_USER:-trinity}"

mysql --protocol=socket -uroot -p"${MYSQL_ROOT_PASSWORD}" <<SQL
CREATE DATABASE IF NOT EXISTS auth       DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE DATABASE IF NOT EXISTS characters DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE DATABASE IF NOT EXISTS world      DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE DATABASE IF NOT EXISTS hotfixes   DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE DATABASE IF NOT EXISTS playerbot  DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE DATABASE IF NOT EXISTS ai_mmo     DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE USER IF NOT EXISTS '${DB_USER_NAME}'@'%' IDENTIFIED BY '${DB_PASSWORD}';
GRANT ALL PRIVILEGES ON auth.*       TO '${DB_USER_NAME}'@'%';
GRANT ALL PRIVILEGES ON characters.* TO '${DB_USER_NAME}'@'%';
GRANT ALL PRIVILEGES ON world.*      TO '${DB_USER_NAME}'@'%';
GRANT ALL PRIVILEGES ON hotfixes.*   TO '${DB_USER_NAME}'@'%';
GRANT ALL PRIVILEGES ON playerbot.*  TO '${DB_USER_NAME}'@'%';
GRANT ALL PRIVILEGES ON ai_mmo.*     TO '${DB_USER_NAME}'@'%';
FLUSH PRIVILEGES;
SQL
