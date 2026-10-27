-- Keep current-boot soul activation bounded at full population.
USE ai_mmo;

CREATE TABLE IF NOT EXISTS soul_attention_schedule (
  soul_id BIGINT UNSIGNED PRIMARY KEY,
  version BIGINT UNSIGNED NOT NULL,
  decision_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  routine_event_kinds JSON NOT NULL,
  review_at TIMESTAMP(3) NOT NULL,
  updated_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  KEY ix_attention_review (review_at, soul_id),
  FOREIGN KEY (decision_id) REFERENCES soul_life_decision(decision_id)
) ENGINE=InnoDB;

ALTER TABLE soul_life_event
  ADD INDEX ix_life_event_runtime_actor (
    source_kind,
    source_identity,
    source_boot_id,
    event_kind,
    actor_soul_id
  );

ALTER TABLE soul_activity_plan
  ADD INDEX ix_activity_executor (adapter, state, expires_at, soul_id);
