-- Model intent is separate from authenticated native offer/result evidence.
USE ai_mmo;
CREATE TABLE IF NOT EXISTS soul_meeting_choice (
  commitment_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  soul_id BIGINT UNSIGNED NOT NULL,
  request_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  scope_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  context_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  state ENUM('pending','complete') NOT NULL DEFAULT 'pending',
  result_json JSON NULL,
  result_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL,
  created_ms BIGINT UNSIGNED NOT NULL,
  expires_ms BIGINT UNSIGNED NOT NULL,
  completed_ms BIGINT UNSIGNED NULL,
  PRIMARY KEY (commitment_id,soul_id),
  UNIQUE KEY one_choice_request (request_id),
  CHECK (expires_ms>created_ms)
) ENGINE=InnoDB;
