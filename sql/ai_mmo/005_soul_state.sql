-- Soul state for the per-soul decision tick. Each soul has at most one
-- current intent; the tick re-decides when the previous one expires or
-- after a cooldown.

USE ai_mmo;

CREATE TABLE soul_state (
  soul_id              BIGINT      PRIMARY KEY,
  current_intent       VARCHAR(32) NOT NULL DEFAULT 'idle',
  target_soul_id       BIGINT      NULL,
  intent_line          TEXT        NULL,                          -- optional line if intent involves saying something
  intent_started_at    TIMESTAMP   NOT NULL DEFAULT CURRENT_TIMESTAMP,
  last_decision_at     TIMESTAMP   NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  last_partner_id      BIGINT      NULL,
  last_partner_at      TIMESTAMP   NULL,
  FOREIGN KEY (soul_id) REFERENCES soul(id) ON DELETE CASCADE,
  INDEX idx_last_decision (last_decision_at),
  INDEX idx_target (target_soul_id)
);
