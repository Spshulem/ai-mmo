-- Gated native duel vertical slice. No generated text, currency or item writes.
USE ai_mmo;
CREATE TABLE IF NOT EXISTS soul_duel_commitment (
  intent_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
  soul_id BIGINT UNSIGNED NOT NULL,
  character_guid INT UNSIGNED NOT NULL,
  player_guid INT UNSIGNED NOT NULL,
  state ENUM('claimed','requested','started','completed','interrupted','indeterminate') NOT NULL,
  created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  deadline TIMESTAMP(3) NOT NULL,
  KEY ix_duel_soul (soul_id, created_at),
  KEY ix_duel_pair (soul_id, player_guid, created_at)
) ENGINE=InnoDB;
