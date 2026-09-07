-- Additive domain storage. Native actions remain disabled until certified.
USE ai_mmo;
CREATE TABLE IF NOT EXISTS soul_commitment (
  commitment_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
  proposal_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  proposal_json JSON NOT NULL,
  state ENUM('proposed','accepted','executing','indeterminate','fulfilled','failed','declined','cancelled','expired') NOT NULL DEFAULT 'proposed',
  version INT UNSIGNED NOT NULL DEFAULT 0,
  deadline_ms BIGINT UNSIGNED NOT NULL,
  updated_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY ix_commitment_deadline (state,deadline_ms)
) ENGINE=InnoDB;
CREATE TABLE IF NOT EXISTS soul_commitment_participant (
  commitment_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  soul_id BIGINT UNSIGNED NOT NULL,
  accepted BOOLEAN NOT NULL DEFAULT FALSE,
  -- NULL permits historical rows; a non-NULL actor has exactly one reservation.
  reserved_soul_id BIGINT UNSIGNED NULL UNIQUE,
  PRIMARY KEY (commitment_id,soul_id),
  FOREIGN KEY (commitment_id) REFERENCES soul_commitment(commitment_id),
  CHECK (reserved_soul_id IS NULL OR reserved_soul_id=soul_id)
) ENGINE=InnoDB;
CREATE TABLE IF NOT EXISTS soul_commitment_event (
  operation_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
  commitment_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  payload_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  payload_json JSON NOT NULL,
  resulting_state VARCHAR(24) NOT NULL,
  resulting_version INT UNSIGNED NOT NULL,
  created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY ix_commitment_event (commitment_id,resulting_version),
  FOREIGN KEY (commitment_id) REFERENCES soul_commitment(commitment_id)
) ENGINE=InnoDB;
