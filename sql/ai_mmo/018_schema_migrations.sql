-- Ordered, checksummed migration ledger for the AI MMO schema.
-- The fail-fast runner records a row only after a migration exits cleanly.

CREATE DATABASE IF NOT EXISTS ai_mmo
  DEFAULT CHARACTER SET utf8mb4
  DEFAULT COLLATE utf8mb4_unicode_ci;

USE ai_mmo;

CREATE TABLE IF NOT EXISTS schema_migration (
  filename        VARCHAR(255) NOT NULL PRIMARY KEY,
  checksum_sha256 CHAR(64) NOT NULL,
  execution_ms    INT UNSIGNED NOT NULL DEFAULT 0,
  applied_at      TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  applied_by      VARCHAR(128) NOT NULL DEFAULT 'migration-runner'
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
