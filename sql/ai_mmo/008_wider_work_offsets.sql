-- Spread work coords to 30-60y from home so the daily commute is visible
-- in-game. The original 007 used a 12-25y range, which made go_to_work /
-- go_home barely register as movement.

USE ai_mmo;

UPDATE soul
SET work_x = home_x + (((id * 17) % 81) - 40),
    work_y = home_y + (((id * 23) % 81) - 40),
    work_z = home_z
WHERE home_x IS NOT NULL;
