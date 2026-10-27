-- One-shot native execution authority for soul-owned activity plans.
USE ai_mmo;

CREATE TABLE IF NOT EXISTS soul_activity_execution_lease (
  lease_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
  activity_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  activity_version BIGINT UNSIGNED NOT NULL,
  decision_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  soul_id BIGINT UNSIGNED NOT NULL,
  adapter VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  target_id BIGINT UNSIGNED NOT NULL,
  boot_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  character_guid BIGINT UNSIGNED NOT NULL,
  actor_generation BIGINT UNSIGNED NOT NULL,
  state ENUM('issued','acknowledged','completed','failed','indeterminate','expired') NOT NULL,
  issued_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  expires_at TIMESTAMP(3) NOT NULL,
  terminal_event_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
  updated_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_activity_execution (activity_id, activity_version),
  KEY ix_execution_actor (soul_id, state, expires_at),
  KEY ix_execution_native (boot_id, character_guid, actor_generation, state),
  FOREIGN KEY (activity_id) REFERENCES soul_activity_plan(activity_id),
  FOREIGN KEY (decision_id) REFERENCES soul_life_decision(decision_id),
  FOREIGN KEY (terminal_event_id) REFERENCES soul_life_event(event_id)
) ENGINE=InnoDB;
