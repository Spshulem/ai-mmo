-- Bounded operator-visible activity ledger for the Soul Inspector.
-- This table stores operational provenance only: never prompts, credentials,
-- authorization headers, embeddings, or environment values.
-- The sidecar deletes rows older than SOUL_ACTIVITY_RETENTION_DAYS (30 by
-- default) in bounded daily batches using idx_soul_activity_time.

USE ai_mmo;

CREATE TABLE IF NOT EXISTS soul_activity_event (
  id              BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  event_id        CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  occurred_at     TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  event_type      VARCHAR(64) NOT NULL,
  source          VARCHAR(32) NOT NULL,
  soul_id         BIGINT NULL,
  player_present  BOOLEAN NOT NULL DEFAULT FALSE,
  correlation_id  CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
  summary         VARCHAR(500) NOT NULL,
  detail_json     JSON NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_soul_activity_event_id (event_id),
  KEY idx_soul_activity_time (occurred_at),
  KEY idx_soul_activity_soul (soul_id, occurred_at),
  KEY idx_soul_activity_type (event_type, occurred_at),
  CONSTRAINT fk_soul_activity_soul FOREIGN KEY (soul_id)
    REFERENCES soul(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS demo_acceptance_evidence (
  scenario        VARCHAR(64) NOT NULL,
  status          ENUM('pending','passed','failed') NOT NULL DEFAULT 'pending',
  evidence_note   VARCHAR(500) NULL,
  verified_at     TIMESTAMP(3) NULL,
  updated_at      TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)
                    ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (scenario)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

INSERT IGNORE INTO demo_acceptance_evidence (scenario) VALUES
  ('cross_session_memory'),
  ('observation_callback'),
  ('natural_language_group'),
  ('lfg_dungeon_run'),
  ('opposite_personas');
