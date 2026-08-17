-- Add 'overheard' to memory.speaker so eavesdropping souls can record
-- third-person memory of conversations they witnessed nearby.

USE ai_mmo;

ALTER TABLE memory MODIFY COLUMN speaker ENUM('player','soul','overheard') NOT NULL;
