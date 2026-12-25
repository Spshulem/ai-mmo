-- Durable synthetic-player identity and population admission state.
-- Profiles are fictional by construction and never contain real addresses,
-- employers, account identifiers, or undisclosed claims of human identity.

USE ai_mmo;

CREATE TABLE IF NOT EXISTS soul_player_profile (
  soul_id                 BIGINT NOT NULL,
  profile_mode            ENUM('player_like','mixed','character_rp') NOT NULL DEFAULT 'player_like',
  fictional_region        VARCHAR(64) NOT NULL,
  timezone_name           VARCHAR(64) NOT NULL,
  age_band                ENUM('18_24','25_34','35_44','45_54','55_plus') NOT NULL,
  fictional_occupation    VARCHAR(96) NOT NULL,
  life_context            VARCHAR(240) NOT NULL,
  play_schedule_json      JSON NOT NULL,
  preferred_content_json  JSON NOT NULL,
  preferred_roles_json    JSON NOT NULL,
  skill_level             ENUM('new','casual','experienced','expert') NOT NULL,
  chat_style              VARCHAR(64) NOT NULL,
  chat_cadence            ENUM('quiet','occasional','social') NOT NULL,
  rp_intensity            TINYINT UNSIGNED NOT NULL,
  social_openness         TINYINT UNSIGNED NOT NULL,
  helpfulness             TINYINT UNSIGNED NOT NULL,
  competitiveness         TINYINT UNSIGNED NOT NULL,
  disclosure_label        VARCHAR(64) NOT NULL DEFAULT 'AI-controlled synthetic player',
  generator_version       VARCHAR(32) NOT NULL,
  generation_seed         VARCHAR(128) NOT NULL,
  created_at              TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at              TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)
                            ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (soul_id),
  KEY idx_soul_profile_mode (profile_mode, rp_intensity),
  CONSTRAINT fk_soul_player_profile_soul FOREIGN KEY (soul_id)
    REFERENCES soul(id) ON DELETE CASCADE,
  CONSTRAINT chk_soul_profile_rp CHECK (rp_intensity <= 100),
  CONSTRAINT chk_soul_profile_social CHECK (social_openness <= 100),
  CONSTRAINT chk_soul_profile_helpful CHECK (helpfulness <= 100),
  CONSTRAINT chk_soul_profile_competitive CHECK (competitiveness <= 100)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS soul_population_state (
  soul_id              BIGINT NOT NULL,
  tier                 ENUM('simulated','embodied','hot') NOT NULL DEFAULT 'simulated',
  admission_reason     VARCHAR(64) NOT NULL DEFAULT 'background_rotation',
  priority_score       SMALLINT UNSIGNED NOT NULL DEFAULT 0,
  scheduled_online_at  TIMESTAMP(3) NULL,
  scheduled_offline_at TIMESTAMP(3) NULL,
  admitted_at          TIMESTAMP(3) NULL,
  last_transition_at   TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at           TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)
                         ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (soul_id),
  KEY idx_population_admission (tier, priority_score, scheduled_online_at),
  CONSTRAINT fk_soul_population_state_soul FOREIGN KEY (soul_id)
    REFERENCES soul(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS soul_public_chat_state (
  soul_id          BIGINT NOT NULL,
  last_public_at   TIMESTAMP(3) NULL,
  last_channel     VARCHAR(16) NULL,
  last_zone_id     INT UNSIGNED NULL,
  last_message_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL,
  updated_at       TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)
                     ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (soul_id),
  KEY idx_public_chat_time (last_public_at),
  KEY idx_public_chat_zone (last_zone_id, last_public_at),
  CONSTRAINT fk_soul_public_chat_state_soul FOREIGN KEY (soul_id)
    REFERENCES soul(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
