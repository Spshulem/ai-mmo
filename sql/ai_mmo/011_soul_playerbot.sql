-- Soul ↔ Playerbot character mapping. When mod-playerbots loads, our
-- adventurer-flagged souls become real characters in acore_characters.
-- This table records the link so Eluna chat hooks can find the soul
-- behind a given bot.

USE ai_mmo;

CREATE TABLE soul_playerbot (
  soul_id           BIGINT PRIMARY KEY,
  character_guid    INT UNSIGNED NOT NULL UNIQUE,  -- acore_characters.characters.guid
  account_id        INT UNSIGNED NOT NULL,         -- acore_auth.account.id
  race              TINYINT UNSIGNED NOT NULL,
  class             TINYINT UNSIGNED NOT NULL,
  level             TINYINT UNSIGNED NOT NULL DEFAULT 1,
  created_at        TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (soul_id) REFERENCES soul(id) ON DELETE CASCADE,
  INDEX idx_char_guid (character_guid)
);

-- Mark a subset of souls as the "adventurer cohort" — these will be
-- materialized as Playerbots once the new stack is up. Roughly 30% of
-- non-stationary souls are picked. (Stationary souls — innkeepers,
-- smiths bound to anvils — stay as creature spawns.)
ALTER TABLE soul ADD COLUMN is_adventurer BOOLEAN NOT NULL DEFAULT FALSE;

UPDATE soul s
SET is_adventurer = TRUE
WHERE s.is_adventurer = FALSE
  AND COALESCE(JSON_UNQUOTE(JSON_EXTRACT(s.persona_json, '$.location.stationary')), 'false') != 'true'
  AND (s.id % 3) = 0;  -- ~33% deterministic selection
