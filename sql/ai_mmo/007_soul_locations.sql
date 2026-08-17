-- Schedule-driven movement primitives. Each soul has a home point, a work
-- point (a few yards from home, simulating a nearby venue), and a shared
-- zone-wide social hub. /soul/decide picks go_home, go_to_work, or
-- go_to_social based on time of day; Eluna walks the creature there.

USE ai_mmo;

ALTER TABLE soul
  ADD COLUMN map        SMALLINT UNSIGNED NOT NULL DEFAULT 0,
  ADD COLUMN home_x     FLOAT NULL,
  ADD COLUMN home_y     FLOAT NULL,
  ADD COLUMN home_z     FLOAT NULL,
  ADD COLUMN work_x     FLOAT NULL,
  ADD COLUMN work_y     FLOAT NULL,
  ADD COLUMN work_z     FLOAT NULL;

-- Seed home from each soul's current creature spawn.
UPDATE soul s
JOIN acore_world.creature c ON c.guid = s.creature_guid
SET s.map    = c.map,
    s.home_x = c.position_x,
    s.home_y = c.position_y,
    s.home_z = c.position_z;

-- Seed work as a random offset 12-25y from home, deterministic via id mod.
UPDATE soul
SET work_x = home_x + (((id * 7) % 27) - 13.5),
    work_y = home_y + (((id * 11) % 27) - 13.5),
    work_z = home_z
WHERE home_x IS NOT NULL;

-- Zone-wide social venues (inn / plaza). Edit later as the world grows.
CREATE TABLE zone_venue (
  id        BIGINT PRIMARY KEY AUTO_INCREMENT,
  zone      VARCHAR(64) NOT NULL,
  kind      ENUM('inn','plaza','market','temple') NOT NULL DEFAULT 'inn',
  name      VARCHAR(128) NOT NULL,
  map       SMALLINT UNSIGNED NOT NULL DEFAULT 0,
  x         FLOAT NOT NULL,
  y         FLOAT NOT NULL,
  z         FLOAT NOT NULL,
  INDEX idx_zone_kind (zone, kind)
);

INSERT INTO zone_venue (zone, kind, name, map, x, y, z) VALUES
  ('Goldshire',       'inn',   "Lion's Pride Inn",      0, -9461,  64, 56),
  ('Stormwind City',  'inn',   "The Gilded Rose",       0, -8835, 624, 96),
  ('Stormwind City',  'plaza', "Cathedral Square",      0, -8584, 865, 104);
