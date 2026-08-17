-- RTS skirmish v1: 1v1 town vs town inside the live world.
-- Each match has two players, fixed arena, hardcoded blueprints, and a TH
-- death = match end. State of truth lives here; Lua drives world side effects.

USE ai_mmo;

CREATE TABLE rts_match (
  id              BIGINT PRIMARY KEY AUTO_INCREMENT,
  player_a_guid   INT NOT NULL,
  player_b_guid   INT NOT NULL,
  arena_id        INT NOT NULL DEFAULT 1,
  status          ENUM('pending','active','done','aborted') NOT NULL DEFAULT 'pending',
  winner_guid     INT NULL,
  started_at      DATETIME NULL,
  ended_at        DATETIME NULL,
  created_at      TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_status_a (status, player_a_guid),
  INDEX idx_status_b (status, player_b_guid)
);

CREATE TABLE rts_player_state (
  match_id        BIGINT NOT NULL,
  player_guid     INT NOT NULL,
  gold            INT NOT NULL DEFAULT 200,
  wood            INT NOT NULL DEFAULT 100,
  stone           INT NOT NULL DEFAULT 100,
  food            INT NOT NULL DEFAULT 0,
  food_cap        INT NOT NULL DEFAULT 10,
  PRIMARY KEY (match_id, player_guid),
  FOREIGN KEY (match_id) REFERENCES rts_match(id) ON DELETE CASCADE
);

CREATE TABLE rts_unit (
  id              BIGINT PRIMARY KEY AUTO_INCREMENT,
  match_id        BIGINT NOT NULL,
  owner_guid      INT NOT NULL,
  kind            ENUM('worker','grunt','archer','catapult') NOT NULL,
  creature_guid   INT UNSIGNED NULL,
  hp              INT NOT NULL,
  hp_max          INT NOT NULL,
  state           ENUM('idle','gather','return','build','attack','move','dead') NOT NULL DEFAULT 'idle',
  -- gather/return state
  resource_kind        ENUM('wood','stone') NULL,
  carrying_qty         INT NOT NULL DEFAULT 0,
  -- build state
  build_kind           VARCHAR(32) NULL,
  build_target_id      BIGINT NULL,
  -- attack/move state
  target_unit_id       BIGINT NULL,
  target_building_id   BIGINT NULL,
  target_x             FLOAT NULL,
  target_y             FLOAT NULL,
  target_z             FLOAT NULL,
  state_at        DATETIME DEFAULT CURRENT_TIMESTAMP,
  created_at      TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (match_id) REFERENCES rts_match(id) ON DELETE CASCADE,
  INDEX idx_match_owner (match_id, owner_guid, state),
  INDEX idx_creature (creature_guid)
);

CREATE TABLE rts_building (
  id              BIGINT PRIMARY KEY AUTO_INCREMENT,
  match_id        BIGINT NOT NULL,
  owner_guid      INT NOT NULL,
  kind            ENUM('town_hall','barracks','lumber_mill','tower') NOT NULL,
  gobj_guid       INT UNSIGNED NULL,
  hp              INT NOT NULL,
  hp_max          INT NOT NULL,
  map             SMALLINT UNSIGNED NOT NULL,
  x               FLOAT NOT NULL,
  y               FLOAT NOT NULL,
  z               FLOAT NOT NULL,
  o               FLOAT NOT NULL DEFAULT 0,
  build_progress  TINYINT UNSIGNED NOT NULL DEFAULT 100,    -- 0..100
  completion_at   DATETIME NULL,
  destroyed_at    DATETIME NULL,
  created_at      TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (match_id) REFERENCES rts_match(id) ON DELETE CASCADE,
  INDEX idx_match_owner (match_id, owner_guid, destroyed_at),
  INDEX idx_gobj (gobj_guid)
);

CREATE TABLE rts_train_queue (
  id              BIGINT PRIMARY KEY AUTO_INCREMENT,
  match_id        BIGINT NOT NULL,
  building_id     BIGINT NOT NULL,
  unit_kind       ENUM('worker','grunt','archer','catapult') NOT NULL,
  ready_at        DATETIME NOT NULL,
  fired           BOOLEAN NOT NULL DEFAULT FALSE,
  FOREIGN KEY (match_id) REFERENCES rts_match(id) ON DELETE CASCADE,
  FOREIGN KEY (building_id) REFERENCES rts_building(id) ON DELETE CASCADE,
  INDEX idx_ready (fired, ready_at)
);

CREATE TABLE rts_resource_node (
  id              BIGINT PRIMARY KEY AUTO_INCREMENT,
  match_id        BIGINT NOT NULL,
  kind            ENUM('wood','stone') NOT NULL,
  gobj_guid       INT UNSIGNED NULL,
  remaining       INT NOT NULL DEFAULT 9999,
  map             SMALLINT UNSIGNED NOT NULL,
  x               FLOAT NOT NULL,
  y               FLOAT NOT NULL,
  z               FLOAT NOT NULL,
  FOREIGN KEY (match_id) REFERENCES rts_match(id) ON DELETE CASCADE,
  INDEX idx_match_kind (match_id, kind, remaining)
);
