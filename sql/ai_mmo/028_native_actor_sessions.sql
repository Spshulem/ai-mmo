-- Private native observation registry; never logs characters in/out itself.
USE ai_mmo;
CREATE TABLE IF NOT EXISTS soul_native_runtime (
  singleton TINYINT UNSIGNED PRIMARY KEY,
  boot_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  started_ms BIGINT UNSIGNED NOT NULL,
  CHECK (singleton=1)
) ENGINE=InnoDB;
CREATE TABLE IF NOT EXISTS soul_native_actor_session (
  soul_id BIGINT UNSIGNED PRIMARY KEY,
  character_guid BIGINT UNSIGNED NOT NULL,
  boot_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  generation BIGINT UNSIGNED NOT NULL,
  sequence_number BIGINT UNSIGNED NOT NULL,
  online BOOLEAN NOT NULL,
  observed_ms BIGINT UNSIGNED NOT NULL,
  payload_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL
) ENGINE=InnoDB;
