-- Planning records are not native consent or participant reservations.
USE ai_mmo;
CREATE TABLE IF NOT EXISTS soul_meeting_plan (
 commitment_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
 site_event_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL UNIQUE,
 craft_operation_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 active_operation_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL UNIQUE,
 scope_exact_text LONGTEXT NOT NULL,
 scope_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 created_ms BIGINT UNSIGNED NOT NULL,
 expires_ms BIGINT UNSIGNED NOT NULL,
 CHECK (expires_ms > created_ms),
 INDEX meeting_plan_expiry (expires_ms)
) ENGINE=InnoDB;
