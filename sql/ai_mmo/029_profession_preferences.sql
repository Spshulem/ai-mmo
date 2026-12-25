-- Durable preferences are intent, not skills, inventory, or execution authority.
USE ai_mmo;
CREATE TABLE IF NOT EXISTS soul_profession_preference (
  soul_id BIGINT UNSIGNED PRIMARY KEY,
  version BIGINT UNSIGNED NOT NULL,
  skills_json JSON NOT NULL,
  updated_ms BIGINT UNSIGNED NOT NULL
) ENGINE=InnoDB;
CREATE TABLE IF NOT EXISTS soul_profession_preference_event (
  event_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
  soul_id BIGINT UNSIGNED NOT NULL,
  payload_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  resulting_version BIGINT UNSIGNED NOT NULL,
  INDEX soul_history (soul_id,resulting_version)
) ENGINE=InnoDB;
