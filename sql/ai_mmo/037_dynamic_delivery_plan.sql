-- Immutable bridge from a verified discovered meeting to one native trade.
USE ai_mmo;
CREATE TABLE IF NOT EXISTS soul_dynamic_delivery_plan (
 meeting_commitment_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
 trade_commitment_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL UNIQUE,
 meeting_operation_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL UNIQUE,
 meeting_event_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL UNIQUE,
 craft_operation_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL UNIQUE,
 demand_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 terms_exact_text LONGTEXT NOT NULL,
 terms_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 created_ms BIGINT UNSIGNED NOT NULL,
 expires_ms BIGINT UNSIGNED NOT NULL,
 CHECK (expires_ms > created_ms),
 INDEX dynamic_delivery_expiry (expires_ms)
) ENGINE=InnoDB;
