-- Durable event -> appraisal -> motivation/activity lifecycle.
-- Additive: legacy soul_goal rows remain readable compatibility projections.
USE ai_mmo;

CREATE TABLE IF NOT EXISTS soul_life_state (
  soul_id BIGINT UNSIGNED PRIMARY KEY,
  state_version BIGINT UNSIGNED NOT NULL DEFAULT 0,
  motivation_version BIGINT UNSIGNED NOT NULL DEFAULT 0,
  attention_version BIGINT UNSIGNED NOT NULL DEFAULT 0,
  active_activity_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
  updated_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  CHECK (state_version >= motivation_version)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS soul_motivation_revision (
  soul_id BIGINT UNSIGNED NOT NULL,
  version BIGINT UNSIGNED NOT NULL,
  prior_version BIGINT UNSIGNED NULL,
  decision_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  cause_event_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  state_json JSON NOT NULL,
  created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (soul_id, version),
  UNIQUE KEY uq_motivation_decision (decision_id),
  KEY ix_motivation_event (cause_event_id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS soul_relationship_revision (
  owner_soul_id BIGINT UNSIGNED NOT NULL,
  counterpart_soul_id BIGINT UNSIGNED NOT NULL,
  version BIGINT UNSIGNED NOT NULL,
  prior_version BIGINT UNSIGNED NULL,
  decision_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  cause_event_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  state_json JSON NOT NULL,
  created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (owner_soul_id, counterpart_soul_id, version),
  KEY ix_relationship_decision (decision_id),
  KEY ix_relationship_event (cause_event_id),
  CHECK (owner_soul_id <> counterpart_soul_id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS soul_life_event (
  event_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
  source_kind ENUM('native','human','system','model') NOT NULL,
  source_identity VARCHAR(128) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  source_boot_id VARCHAR(128) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  dedupe_key VARCHAR(191) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  event_kind VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  actor_soul_id BIGINT UNSIGNED NULL,
  actor_generation BIGINT UNSIGNED NULL,
  occurred_at_ms BIGINT UNSIGNED NOT NULL,
  observed_at_ms BIGINT UNSIGNED NOT NULL,
  audience ENUM('self','private','group','public','operator') NOT NULL,
  authority ENUM('observed','claimed','interpreted') NOT NULL,
  payload_version SMALLINT UNSIGNED NOT NULL,
  payload_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  payload_json JSON NOT NULL,
  created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_life_event_source (source_kind, source_identity, source_boot_id, dedupe_key),
  KEY ix_life_event_time (observed_at_ms, event_id),
  CHECK (observed_at_ms >= occurred_at_ms)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS soul_event_inbox (
  inbox_id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  soul_id BIGINT UNSIGNED NOT NULL,
  event_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  sequence_no BIGINT UNSIGNED NOT NULL,
  priority TINYINT UNSIGNED NOT NULL,
  state ENUM('pending','claimed','considered','deferred','degraded','dead_letter') NOT NULL DEFAULT 'pending',
  not_before TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  review_deadline TIMESTAMP(3) NOT NULL,
  claimed_by VARCHAR(96) CHARACTER SET ascii COLLATE ascii_bin NULL,
  claim_token CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
  lease_until TIMESTAMP(3) NULL,
  attempts SMALLINT UNSIGNED NOT NULL DEFAULT 0,
  expected_state_version BIGINT UNSIGNED NULL,
  expected_motivation_version BIGINT UNSIGNED NULL,
  decision_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
  degradation_code VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL,
  created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_inbox_delivery (soul_id, event_id),
  UNIQUE KEY uq_inbox_sequence (soul_id, sequence_no),
  KEY ix_inbox_due (state, not_before, priority, inbox_id),
  KEY ix_inbox_lease (state, lease_until),
  FOREIGN KEY (event_id) REFERENCES soul_life_event(event_id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS soul_life_decision (
  decision_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
  soul_id BIGINT UNSIGNED NOT NULL,
  inbox_id BIGINT UNSIGNED NOT NULL,
  trigger_event_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  expected_state_version BIGINT UNSIGNED NOT NULL,
  expected_motivation_version BIGINT UNSIGNED NOT NULL,
  result_json JSON NOT NULL,
  result_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  state ENUM('evaluated','committed','stale','rejected','failed') NOT NULL,
  model VARCHAR(96) CHARACTER SET ascii COLLATE ascii_bin NULL,
  tokens_in INT UNSIGNED NULL,
  tokens_out INT UNSIGNED NULL,
  created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  committed_at TIMESTAMP(3) NULL,
  KEY ix_life_decision_inbox (inbox_id, created_at),
  KEY ix_life_decision_soul (soul_id, created_at),
  FOREIGN KEY (inbox_id) REFERENCES soul_event_inbox(inbox_id),
  FOREIGN KEY (trigger_event_id) REFERENCES soul_life_event(event_id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS soul_activity_plan (
  activity_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
  soul_id BIGINT UNSIGNED NOT NULL,
  version BIGINT UNSIGNED NOT NULL DEFAULT 1,
  parent_decision_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  purpose_text VARCHAR(500) NOT NULL,
  adapter VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL,
  scope_json JSON NOT NULL,
  state ENUM('approved','active','blocked','suspended','completed','failed','cancelled','expired') NOT NULL,
  review_at TIMESTAMP(3) NOT NULL,
  expires_at TIMESTAMP(3) NOT NULL,
  terminal_event_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
  created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_activity_version (soul_id, activity_id, version),
  KEY ix_activity_owner (soul_id, state, review_at),
  FOREIGN KEY (parent_decision_id) REFERENCES soul_life_decision(decision_id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS soul_refusal_context (
  soul_id BIGINT UNSIGNED NOT NULL,
  opportunity_fingerprint CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  motivation_version BIGINT UNSIGNED NOT NULL,
  evidence_version BIGINT UNSIGNED NOT NULL,
  decision_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  reconsider_after TIMESTAMP(3) NULL,
  state ENUM('active','superseded','expired') NOT NULL DEFAULT 'active',
  created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (soul_id, opportunity_fingerprint),
  KEY ix_refusal_review (state, reconsider_after)
) ENGINE=InnoDB;

-- Existing souls have no fabricated motivation. Version zero means an
-- attributable self-assessment is required before soul-owned execution.
INSERT IGNORE INTO soul_life_state (soul_id)
SELECT id FROM soul;
