-- AI MMO RTS v2 deterministic aggregate.
-- Additive migration: the prototype rts_* tables and /rts routes remain live
-- until the v2 runtime/recovery release gates have passed.

CREATE TABLE IF NOT EXISTS rts_v2_blueprint (
  revision           VARCHAR(32) NOT NULL,
  category           VARCHAR(32) NOT NULL,
  blueprint_id       VARCHAR(64) NOT NULL,
  definition_json    JSON NOT NULL,
  created_at         TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (revision, category, blueprint_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS rts_v2_match (
  id                  CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  mode                VARCHAR(16) NOT NULL,
  status              VARCHAR(24) NOT NULL,
  state_version       BIGINT UNSIGNED NOT NULL DEFAULT 0,
  epoch               INT UNSIGNED NOT NULL,
  arena_id            INT UNSIGNED NOT NULL,
  arena_revision      VARCHAR(32) NOT NULL,
  difficulty          VARCHAR(16) NOT NULL DEFAULT 'normal',
  seed                BIGINT UNSIGNED NOT NULL,
  simulation_revision VARCHAR(32) NOT NULL,
  lease_owner         VARCHAR(128) NULL,
  lease_expires_at    DATETIME(3) NULL,
  created_at          DATETIME(3) NOT NULL,
  started_at          DATETIME(3) NULL,
  timeout_at          DATETIME(3) NULL,
  finished_at         DATETIME(3) NULL,
  winner_team_id      VARCHAR(32) NULL,
  finish_reason       VARCHAR(64) NULL,
  heartbeat_at        DATETIME(3) NULL,
  cleanup_state       VARCHAR(24) NOT NULL DEFAULT 'pending',
  PRIMARY KEY (id),
  KEY idx_rts_v2_match_status (status, timeout_at),
  KEY idx_rts_v2_match_arena (arena_id, arena_revision, status),
  CONSTRAINT chk_rts_v2_match_epoch CHECK (epoch > 0),
  CONSTRAINT chk_rts_v2_match_version CHECK (state_version >= 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS rts_v2_arena_lease (
  arena_id          INT UNSIGNED NOT NULL,
  arena_revision    VARCHAR(32) NOT NULL,
  match_id          CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  epoch             INT UNSIGNED NOT NULL,
  lease_owner       VARCHAR(128) NOT NULL,
  expires_at        DATETIME(3) NOT NULL,
  heartbeat_at      DATETIME(3) NOT NULL,
  PRIMARY KEY (arena_id, arena_revision),
  UNIQUE KEY uq_rts_v2_lease_match (match_id),
  CONSTRAINT fk_rts_v2_lease_match FOREIGN KEY (match_id)
    REFERENCES rts_v2_match(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS rts_v2_participant (
  match_id          CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  actor_id          VARCHAR(128) NOT NULL,
  team_id           VARCHAR(32) NOT NULL,
  commander_type    VARCHAR(24) NOT NULL,
  soul_id           BIGINT UNSIGNED NULL,
  connection_state  VARCHAR(24) NOT NULL DEFAULT 'connected',
  last_sequence     BIGINT UNSIGNED NOT NULL DEFAULT 0,
  original_map      INT NULL,
  original_x        DOUBLE NULL,
  original_y        DOUBLE NULL,
  original_z        DOUBLE NULL,
  original_o        DOUBLE NULL,
  original_scale    DOUBLE NULL,
  joined_at         DATETIME(3) NULL,
  left_at           DATETIME(3) NULL,
  result             VARCHAR(16) NOT NULL DEFAULT 'pending',
  PRIMARY KEY (match_id, actor_id),
  UNIQUE KEY uq_rts_v2_participant_team (match_id, team_id, actor_id),
  CONSTRAINT fk_rts_v2_participant_match FOREIGN KEY (match_id)
    REFERENCES rts_v2_match(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS rts_v2_team_state (
  match_id          CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  team_id           VARCHAR(32) NOT NULL,
  gold              BIGINT UNSIGNED NOT NULL DEFAULT 0,
  wood              BIGINT UNSIGNED NOT NULL DEFAULT 0,
  stone             BIGINT UNSIGNED NOT NULL DEFAULT 0,
  food_used         INT UNSIGNED NOT NULL DEFAULT 0,
  food_reserved     INT UNSIGNED NOT NULL DEFAULT 0,
  food_cap          INT UNSIGNED NOT NULL DEFAULT 0,
  upgrades_json     JSON NOT NULL,
  lock_version      BIGINT UNSIGNED NOT NULL DEFAULT 0,
  PRIMARY KEY (match_id, team_id),
  CONSTRAINT fk_rts_v2_team_match FOREIGN KEY (match_id)
    REFERENCES rts_v2_match(id) ON DELETE CASCADE,
  CONSTRAINT chk_rts_v2_food CHECK (food_used + food_reserved <= food_cap)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS rts_v2_entity (
  id                  VARCHAR(128) NOT NULL,
  match_id            CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  epoch               INT UNSIGNED NOT NULL,
  team_id             VARCHAR(32) NULL,
  owner_id            VARCHAR(128) NULL,
  category            VARCHAR(32) NOT NULL,
  blueprint_id        VARCHAR(64) NOT NULL,
  blueprint_revision  VARCHAR(32) NOT NULL,
  x                   DOUBLE NOT NULL,
  y                   DOUBLE NOT NULL,
  health              INT UNSIGNED NOT NULL,
  max_health          INT UNSIGNED NOT NULL,
  entity_state        VARCHAR(24) NOT NULL,
  is_primary          BOOLEAN NOT NULL DEFAULT FALSE,
  native_guid         BIGINT UNSIGNED NULL,
  spawn_revision      INT UNSIGNED NOT NULL DEFAULT 0,
  queue_json          JSON NULL,
  lock_version        BIGINT UNSIGNED NOT NULL DEFAULT 0,
  PRIMARY KEY (id),
  UNIQUE KEY uq_rts_v2_native_guid (match_id, epoch, native_guid),
  KEY idx_rts_v2_entity_match (match_id, epoch, team_id, entity_state),
  CONSTRAINT fk_rts_v2_entity_match FOREIGN KEY (match_id)
    REFERENCES rts_v2_match(id) ON DELETE CASCADE,
  CONSTRAINT fk_rts_v2_entity_blueprint FOREIGN KEY
    (blueprint_revision, category, blueprint_id)
    REFERENCES rts_v2_blueprint(revision, category, blueprint_id),
  CONSTRAINT chk_rts_v2_entity_health CHECK (health <= max_health)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS rts_v2_command (
  command_id        CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  match_id          CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  epoch             INT UNSIGNED NOT NULL,
  actor_id          VARCHAR(128) NOT NULL,
  expected_version  BIGINT UNSIGNED NOT NULL,
  committed_version BIGINT UNSIGNED NOT NULL,
  command_type      VARCHAR(64) NOT NULL,
  intent_json       JSON NOT NULL,
  status            VARCHAR(16) NOT NULL,
  result_json       JSON NOT NULL,
  error_code        VARCHAR(64) NULL,
  created_at_ms     BIGINT UNSIGNED NOT NULL,
  created_at        TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (match_id, command_id),
  KEY idx_rts_v2_command_actor (match_id, actor_id, created_at),
  CONSTRAINT fk_rts_v2_command_match FOREIGN KEY (match_id)
    REFERENCES rts_v2_match(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS rts_v2_event (
  match_id          CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  epoch             INT UNSIGNED NOT NULL,
  sequence          BIGINT UNSIGNED NOT NULL,
  event_type        VARCHAR(64) NOT NULL,
  actor_id          VARCHAR(128) NULL,
  entity_id         VARCHAR(128) NULL,
  payload_json      JSON NOT NULL,
  occurred_at_ms    BIGINT UNSIGNED NOT NULL,
  causation_command_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
  created_at        TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (match_id, epoch, sequence),
  KEY idx_rts_v2_event_command (match_id, causation_command_id),
  CONSTRAINT fk_rts_v2_event_match FOREIGN KEY (match_id)
    REFERENCES rts_v2_match(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS rts_v2_snapshot (
  match_id          CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  epoch             INT UNSIGNED NOT NULL,
  state_version     BIGINT UNSIGNED NOT NULL,
  simulation_revision VARCHAR(32) NOT NULL,
  state_json        JSON NOT NULL,
  checksum          CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  created_at        TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (match_id, epoch, state_version),
  KEY idx_rts_v2_snapshot_latest (match_id, state_version),
  CONSTRAINT fk_rts_v2_snapshot_match FOREIGN KEY (match_id)
    REFERENCES rts_v2_match(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS rts_v2_ai_plan (
  id                  BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  match_id            CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  team_id             VARCHAR(32) NOT NULL,
  soul_id             BIGINT UNSIGNED NULL,
  model               VARCHAR(128) NOT NULL,
  reasoning_effort    VARCHAR(16) NOT NULL,
  prompt_version      VARCHAR(32) NOT NULL,
  schema_version      VARCHAR(32) NOT NULL,
  input_snapshot_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  plan_json           JSON NULL,
  validation_status   VARCHAR(32) NOT NULL,
  fallback_reason     VARCHAR(128) NULL,
  latency_ms          INT UNSIGNED NULL,
  tokens_in           INT UNSIGNED NULL,
  tokens_out          INT UNSIGNED NULL,
  created_at          TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  KEY idx_rts_v2_ai_plan_match (match_id, team_id, created_at),
  CONSTRAINT fk_rts_v2_ai_plan_match FOREIGN KEY (match_id)
    REFERENCES rts_v2_match(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Runtime bridge ingress is deliberately separate from the deterministic
-- simulation event log. Native observations cannot masquerade as combat or
-- economy authority, and retry identity is scoped to one runtime server.
CREATE TABLE IF NOT EXISTS rts_v2_runtime_server (
  server_id           VARCHAR(128) NOT NULL,
  draining            BOOLEAN NOT NULL DEFAULT FALSE,
  last_heartbeat_at   DATETIME(3) NULL,
  last_reconcile_at   DATETIME(3) NULL,
  last_error          VARCHAR(255) NULL,
  updated_at          TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)
                       ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (server_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS rts_v2_runtime_event (
  server_id           VARCHAR(128) NOT NULL,
  event_id            CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  match_id            CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  epoch               INT UNSIGNED NOT NULL,
  runtime_sequence    BIGINT UNSIGNED NOT NULL,
  event_type          VARCHAR(64) NOT NULL,
  entity_id           VARCHAR(128) NULL,
  native_guid         BIGINT UNSIGNED NULL,
  payload_json        JSON NOT NULL,
  observed_at_ms      BIGINT UNSIGNED NOT NULL,
  created_at          TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (server_id, event_id),
  UNIQUE KEY uq_rts_v2_runtime_event_sequence
    (server_id, match_id, epoch, runtime_sequence),
  KEY idx_rts_v2_runtime_event_match (match_id, epoch, created_at),
  CONSTRAINT fk_rts_v2_runtime_event_match FOREIGN KEY (match_id)
    REFERENCES rts_v2_match(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS rts_v2_runtime_command (
  sequence            BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  server_id           VARCHAR(128) NOT NULL,
  command_id          CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  match_id            CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  epoch               INT UNSIGNED NOT NULL,
  action_type         VARCHAR(64) NOT NULL,
  payload_json        JSON NOT NULL,
  available_at        DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  delivered_at        DATETIME(3) NULL,
  acknowledged_at     DATETIME(3) NULL,
  created_at          TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (sequence),
  UNIQUE KEY uq_rts_v2_runtime_command_id (server_id, command_id),
  KEY idx_rts_v2_runtime_command_delivery
    (server_id, acknowledged_at, sequence),
  CONSTRAINT fk_rts_v2_runtime_command_match FOREIGN KEY (match_id)
    REFERENCES rts_v2_match(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS rts_v2_metric_sample (
  id                  BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  metric_name         VARCHAR(96) NOT NULL,
  match_id            CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
  epoch               INT UNSIGNED NULL,
  value_double        DOUBLE NOT NULL,
  unit                VARCHAR(24) NOT NULL,
  labels_json         JSON NOT NULL,
  observed_at         TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  KEY idx_rts_v2_metric_window (metric_name, observed_at),
  KEY idx_rts_v2_metric_match (match_id, epoch, observed_at),
  CONSTRAINT fk_rts_v2_metric_match FOREIGN KEY (match_id)
    REFERENCES rts_v2_match(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

INSERT INTO rts_v2_blueprint (revision, category, blueprint_id, definition_json) VALUES
  ('rts-v2.1', 'unit', 'worker', JSON_OBJECT('food', 1, 'train_ms', 15000, 'max_health', 100)),
  ('rts-v2.1', 'unit', 'grunt', JSON_OBJECT('food', 2, 'train_ms', 25000, 'max_health', 250)),
  ('rts-v2.1', 'unit', 'archer', JSON_OBJECT('food', 2, 'train_ms', 25000, 'max_health', 150)),
  ('rts-v2.1', 'unit', 'catapult', JSON_OBJECT('food', 4, 'train_ms', 60000, 'max_health', 300)),
  ('rts-v2.1', 'building', 'town_hall', JSON_OBJECT('build_ms', 60000, 'max_health', 1500)),
  ('rts-v2.1', 'building', 'barracks', JSON_OBJECT('build_ms', 30000, 'max_health', 800)),
  ('rts-v2.1', 'building', 'lumber_mill', JSON_OBJECT('build_ms', 20000, 'max_health', 600)),
  ('rts-v2.1', 'building', 'tower', JSON_OBJECT('build_ms', 25000, 'max_health', 1000)),
  ('rts-v2.1', 'building', 'shrine', JSON_OBJECT('build_ms', 35000, 'max_health', 900)),
  ('rts-v2.1', 'upgrade', 'attack', JSON_OBJECT('max_level', 3, 'research_ms', 30000)),
  ('rts-v2.1', 'upgrade', 'armor', JSON_OBJECT('max_level', 3, 'research_ms', 30000)),
  ('rts-v2.1', 'upgrade', 'gathering', JSON_OBJECT('max_level', 3, 'research_ms', 25000)),
  ('rts-v2.1', 'upgrade', 'capacity', JSON_OBJECT('max_level', 3, 'research_ms', 25000)),
  ('rts-v2.1', 'upgrade', 'tower', JSON_OBJECT('max_level', 3, 'research_ms', 35000)),
  ('rts-v2.1', 'resource_node', 'gold_mine', JSON_OBJECT('resource', 'gold', 'capacity', 2000)),
  ('rts-v2.1', 'resource_node', 'tree', JSON_OBJECT('resource', 'wood', 'capacity', 1200)),
  ('rts-v2.1', 'resource_node', 'stone_deposit', JSON_OBJECT('resource', 'stone', 'capacity', 1000))
ON DUPLICATE KEY UPDATE definition_json = VALUES(definition_json);
