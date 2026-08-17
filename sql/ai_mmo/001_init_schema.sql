-- ai_mmo schema — souls, communities, memory, insights, world events.
-- Lives on the same MySQL instance as acore_world / acore_characters.
-- Idempotent: safe to re-run.

CREATE DATABASE IF NOT EXISTS ai_mmo
  DEFAULT CHARACTER SET utf8mb4
  DEFAULT COLLATE utf8mb4_unicode_ci;

USE ai_mmo;

-- Communities: extended families, work crews, neighborhoods, guilds.
-- Generated first; souls are then placed inside them.
CREATE TABLE IF NOT EXISTS community (
  id           BIGINT PRIMARY KEY AUTO_INCREMENT,
  name         VARCHAR(128) NOT NULL,
  kind         ENUM('family','work_crew','guild','neighborhood','drinking_circle','cult','militia') NOT NULL,
  zone         VARCHAR(64) NOT NULL,
  description  TEXT NOT NULL,
  story_arc    TEXT,
  created_at   TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_zone (zone),
  INDEX idx_kind (kind)
);

-- A soul: one persona, bound to one creature spawn (creature.guid in acore_world).
CREATE TABLE IF NOT EXISTS soul (
  id              BIGINT PRIMARY KEY AUTO_INCREMENT,
  creature_guid   INT NOT NULL UNIQUE,
  creature_entry  INT NOT NULL,
  name            VARCHAR(64) NOT NULL,
  persona_json    JSON NOT NULL,
  primary_goal    VARCHAR(255),
  faction         ENUM('alliance','horde','neutral') NOT NULL,
  is_playerbot    BOOLEAN NOT NULL DEFAULT 0,
  spawn_zone      VARCHAR(64) NOT NULL,
  created_at      TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_creature_guid (creature_guid),
  INDEX idx_zone (spawn_zone),
  INDEX idx_faction (faction)
);

-- Soul ↔ community membership (many-to-many).
CREATE TABLE IF NOT EXISTS soul_community (
  soul_id      BIGINT NOT NULL,
  community_id BIGINT NOT NULL,
  role         VARCHAR(64),
  PRIMARY KEY (soul_id, community_id),
  FOREIGN KEY (soul_id)      REFERENCES soul(id) ON DELETE CASCADE,
  FOREIGN KEY (community_id) REFERENCES community(id) ON DELETE CASCADE
);

-- Soul ↔ soul relationships (named edges in the social graph).
CREATE TABLE IF NOT EXISTS soul_relationship (
  src_soul_id  BIGINT NOT NULL,
  dst_soul_id  BIGINT NOT NULL,
  kind         VARCHAR(64) NOT NULL,
  notes        TEXT,
  PRIMARY KEY (src_soul_id, dst_soul_id, kind),
  FOREIGN KEY (src_soul_id) REFERENCES soul(id) ON DELETE CASCADE,
  FOREIGN KEY (dst_soul_id) REFERENCES soul(id) ON DELETE CASCADE,
  INDEX idx_dst (dst_soul_id, kind)
);

-- Per-(player, soul) chat memory. Append-only.
CREATE TABLE IF NOT EXISTS memory (
  id             BIGINT PRIMARY KEY AUTO_INCREMENT,
  player_guid    INT NOT NULL,
  soul_id        BIGINT NOT NULL,
  speaker        ENUM('player','soul') NOT NULL,
  content        TEXT NOT NULL,
  importance     TINYINT NOT NULL DEFAULT 5,
  ts             TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_pair (player_guid, soul_id, ts),
  FOREIGN KEY (soul_id) REFERENCES soul(id) ON DELETE CASCADE
);

-- LLM-distilled summary of what a soul "knows" about a particular player.
-- One row per (player, soul). Updated by reflection cron.
CREATE TABLE IF NOT EXISTS insight (
  player_guid   INT NOT NULL,
  soul_id       BIGINT NOT NULL,
  insight_text  TEXT NOT NULL,
  trust_level   TINYINT NOT NULL DEFAULT 5,
  last_updated  TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (player_guid, soul_id),
  FOREIGN KEY (soul_id) REFERENCES soul(id) ON DELETE CASCADE
);

-- Server-wide events souls can gossip about. Phase 2.
CREATE TABLE IF NOT EXISTS world_event (
  id          BIGINT PRIMARY KEY AUTO_INCREMENT,
  kind        VARCHAR(64) NOT NULL,
  description TEXT NOT NULL,
  ts          TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_ts (ts)
);

-- Generation run log (debug + idempotency).
CREATE TABLE IF NOT EXISTS generation_run (
  id          BIGINT PRIMARY KEY AUTO_INCREMENT,
  zone        VARCHAR(64) NOT NULL,
  community_count   INT NOT NULL DEFAULT 0,
  soul_count        INT NOT NULL DEFAULT 0,
  cost_usd          DECIMAL(10,4) NOT NULL DEFAULT 0,
  started_at  TIMESTAMP NOT NULL,
  finished_at TIMESTAMP NULL,
  notes       TEXT,
  INDEX idx_zone (zone)
);
