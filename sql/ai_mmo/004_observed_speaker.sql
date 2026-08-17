-- Add 'observed' to memory.speaker so souls can record memories of
-- non-verbal events they witnessed (kills, levels, deaths).

USE ai_mmo;

ALTER TABLE memory MODIFY COLUMN speaker
  ENUM('player','soul','overheard','observed') NOT NULL;
