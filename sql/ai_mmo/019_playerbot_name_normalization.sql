-- Normalize mapped Playerbot character names to AzerothCore's lookup key.
-- MUST run with the worldserver stopped: ObjectAccessor's online name map is
-- populated at login and cannot be safely rewritten underneath live sessions.

DROP PROCEDURE IF EXISTS ai_mmo.assert_playerbot_name_backfill_safe;
DELIMITER //
CREATE PROCEDURE ai_mmo.assert_playerbot_name_backfill_safe()
BEGIN
  IF EXISTS (
    SELECT 1
    FROM ai_mmo.soul_playerbot sp
    JOIN acore_characters.characters c ON c.guid = sp.character_guid
    WHERE c.online <> 0
  ) THEN
    SIGNAL SQLSTATE '45000'
      SET MESSAGE_TEXT = 'playerbot name normalization requires every mapped character offline';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM ai_mmo.soul_playerbot sp
    JOIN acore_characters.characters c ON c.guid = sp.character_guid
    GROUP BY CONCAT(UPPER(LEFT(c.name, 1)), LOWER(SUBSTRING(c.name, 2)))
    HAVING COUNT(*) > 1
  ) THEN
    SIGNAL SQLSTATE '45000'
      SET MESSAGE_TEXT = 'canonical Playerbot names collide with one another';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM ai_mmo.soul_playerbot sp
    JOIN acore_characters.characters mapped ON mapped.guid = sp.character_guid
    JOIN acore_characters.characters other
      ON other.guid <> mapped.guid
     AND LOWER(other.name) = LOWER(CONCAT(UPPER(LEFT(mapped.name, 1)), LOWER(SUBSTRING(mapped.name, 2))))
  ) THEN
    SIGNAL SQLSTATE '45000'
      SET MESSAGE_TEXT = 'a canonical Playerbot name collides with another character';
  END IF;
END//
DELIMITER ;

CALL ai_mmo.assert_playerbot_name_backfill_safe();

START TRANSACTION;
CALL ai_mmo.assert_playerbot_name_backfill_safe();
UPDATE acore_characters.characters c
JOIN ai_mmo.soul_playerbot sp ON sp.character_guid = c.guid
SET c.name = CONCAT(UPPER(LEFT(c.name, 1)), LOWER(SUBSTRING(c.name, 2)))
WHERE BINARY c.name <>
      BINARY CONCAT(UPPER(LEFT(c.name, 1)), LOWER(SUBSTRING(c.name, 2)));
COMMIT;

DROP PROCEDURE ai_mmo.assert_playerbot_name_backfill_safe;

-- Cache-safe postcondition: no mapped session is online and every stored name
-- is already identical to the lookup normalization the core will perform.
SELECT COUNT(*) AS unsafe_mapped_playerbot_rows
FROM ai_mmo.soul_playerbot sp
JOIN acore_characters.characters c ON c.guid = sp.character_guid
WHERE c.online <> 0
   OR BINARY c.name <>
      BINARY CONCAT(UPPER(LEFT(c.name, 1)), LOWER(SUBSTRING(c.name, 2)));
