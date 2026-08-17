-- RTS building upgrades: each building can be upgraded up to level 3.
-- Higher level = more HP (and, for towers, more damage). Cost scales.

USE ai_mmo;

ALTER TABLE rts_building
  ADD COLUMN level TINYINT UNSIGNED NOT NULL DEFAULT 1 AFTER kind;
