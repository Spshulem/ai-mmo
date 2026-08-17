-- Goals + interrupt-driven check-ins.
--
-- Each soul has a current top-level goal (player- or LLM-set). Their
-- behavior is deterministic (mod-playerbots strategies for adventurer
-- bots, schedule + decide-tick for stationary souls) UNTIL an interrupt
-- fires — at which point the sidecar's /soul/checkin LLM call decides
-- the next intent given the goal, the interrupt, and the current state.
--
-- This is the BDI / interrupt-driven model:
--   goal: "level to 25 by killing wolves in Westfall"
--   intent: "walking to Westfall"
--   autopilot until: attacked, bag full, quest done, /w from player, ...
-- On interrupt → check-in LLM → new intent.

USE ai_mmo;

CREATE TABLE soul_goal (
  soul_id           BIGINT PRIMARY KEY,
  goal_text         TEXT NOT NULL,
  -- "free-text" intent: what the soul is doing right now toward the goal
  intent_text       TEXT NULL,
  -- Optional structured intent: kind=walk_to/kill/quest/return_home/idle, plus args
  intent_kind       VARCHAR(32) NULL,
  intent_args       JSON NULL,
  -- Set by player or by LLM (planning) — distinguishes "soul agency" from
  -- "human commanded".
  goal_source       ENUM('llm_plan','player_command','self_chosen') NOT NULL DEFAULT 'self_chosen',
  goal_started_at   TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  intent_started_at TIMESTAMP NULL,
  last_checkin_at   TIMESTAMP NULL,
  last_interrupt    VARCHAR(32) NULL,  -- e.g. 'attacked', 'whispered', 'bag_full'
  FOREIGN KEY (soul_id) REFERENCES soul(id) ON DELETE CASCADE
);

-- Audit log: every interrupt + check-in, so we can see how a soul's plan
-- evolves over time. Optional.
CREATE TABLE soul_checkin_log (
  id              BIGINT PRIMARY KEY AUTO_INCREMENT,
  soul_id         BIGINT NOT NULL,
  ts              TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  interrupt_kind  VARCHAR(32) NOT NULL,
  interrupt_ctx   TEXT NULL,
  prior_intent    TEXT NULL,
  new_intent      TEXT NULL,
  reasoning       TEXT NULL,
  FOREIGN KEY (soul_id) REFERENCES soul(id) ON DELETE CASCADE,
  INDEX idx_soul_ts (soul_id, ts)
);
