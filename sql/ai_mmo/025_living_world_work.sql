-- Additive, inert until living-world is explicitly enabled for a cohort.
USE ai_mmo;

CREATE TABLE IF NOT EXISTS soul_world_event (
  event_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
  actor_soul_id BIGINT UNSIGNED NOT NULL,
  occurred_at_ms BIGINT UNSIGNED NOT NULL,
  payload_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  payload_json JSON NOT NULL,
  created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY ix_world_event_actor (actor_soul_id, occurred_at_ms)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS soul_action (
  action_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
  intent_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL UNIQUE,
  soul_id BIGINT UNSIGNED NOT NULL,
  kind VARCHAR(32) NOT NULL,
  payload_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  payload_json JSON NOT NULL,
  state ENUM('queued','dispatched','applied','rejected','indeterminate','expired','cancelled') NOT NULL DEFAULT 'queued',
  fence INT UNSIGNED NOT NULL DEFAULT 0,
  worker_id VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL,
  deadline_ms BIGINT UNSIGNED NOT NULL,
  lease_until_ms BIGINT UNSIGNED NULL,
  created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY ix_action_queue (state, deadline_ms),
  KEY ix_action_lease (state, lease_until_ms)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS soul_action_receipt (
  receipt_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
  action_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  payload_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  payload_json JSON NOT NULL,
  created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY ix_receipt_action (action_id),
  FOREIGN KEY (action_id) REFERENCES soul_action(action_id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS soul_work_outbox (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  action_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  kind VARCHAR(32) NOT NULL,
  payload_json JSON NOT NULL,
  projected_at TIMESTAMP(3) NULL,
  created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY ix_outbox_pending (projected_at, id),
  FOREIGN KEY (action_id) REFERENCES soul_action(action_id)
) ENGINE=InnoDB;

-- Reserved for the subsequent atomic per-call budget integration. Existing
-- aggregate accounting remains authoritative until that integration ships.
CREATE TABLE IF NOT EXISTS model_call_reservation (
  reservation_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
  budget_day DATE NOT NULL,
  priority ENUM('human','commitment','background') NOT NULL,
  model VARCHAR(96) NOT NULL,
  reserved_usd DECIMAL(12,6) NOT NULL,
  settled_usd DECIMAL(12,6) NULL,
  state ENUM('reserved','uncertain','settled','released') NOT NULL DEFAULT 'reserved',
  created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY ix_call_budget (budget_day, priority, state),
  CHECK (reserved_usd >= 0 AND (settled_usd IS NULL OR settled_usd >= 0))
) ENGINE=InnoDB;
