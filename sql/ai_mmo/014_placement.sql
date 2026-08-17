-- Player placement: catalog of buyable gameobjects + per-player placed
-- objects. Players can buy a "deed" (qty in player_inventory) and place
-- it within radius of a property they own. Placed gameobjects are real
-- spawned gameobjects in acore_world, tracked here for pickup/refund.

USE ai_mmo;

-- Catalog of placeable gameobjects. References acore_world.gameobject_template.entry.
CREATE TABLE economy_catalog (
  id              BIGINT PRIMARY KEY AUTO_INCREMENT,
  gobj_entry      INT UNSIGNED NOT NULL,                   -- gameobject_template.entry
  display_name    VARCHAR(120) NOT NULL,                   -- friendly display
  category        ENUM('bed','chair','table','banner','door','candle',
                       'bottle','crate','house','tent','fence','well',
                       'forge','cookfire','decor') NOT NULL,
  price_copper    BIGINT NOT NULL DEFAULT 5000,            -- 50s default
  active          BOOLEAN NOT NULL DEFAULT TRUE,
  UNIQUE KEY u_entry (gobj_entry),
  INDEX idx_cat (category, active, price_copper)
);

-- Player wallet of unplaced "deeds" (purchased, not yet placed).
CREATE TABLE player_deed (
  id              BIGINT PRIMARY KEY AUTO_INCREMENT,
  player_guid     INT NOT NULL,
  catalog_id      BIGINT NOT NULL,
  qty             INT NOT NULL DEFAULT 1,
  acquired_at     TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (catalog_id) REFERENCES economy_catalog(id) ON DELETE CASCADE,
  UNIQUE KEY u_player_item (player_guid, catalog_id)
);

-- Currently placed objects in the world. gobj_db_guid is the row in
-- acore_world.gameobject — non-NULL while spawned, NULL after pickup.
CREATE TABLE placed_object (
  id              BIGINT PRIMARY KEY AUTO_INCREMENT,
  player_guid     INT NOT NULL,
  property_id     BIGINT NULL,                              -- placed within this property
  catalog_id      BIGINT NOT NULL,
  gobj_entry      INT UNSIGNED NOT NULL,
  gobj_db_guid    INT UNSIGNED NULL,                        -- acore_world.gameobject.guid
  map             SMALLINT UNSIGNED NOT NULL,
  x               FLOAT NOT NULL,
  y               FLOAT NOT NULL,
  z               FLOAT NOT NULL,
  o               FLOAT NOT NULL,
  placed_at       TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  picked_up_at    TIMESTAMP NULL,
  FOREIGN KEY (catalog_id) REFERENCES economy_catalog(id) ON DELETE CASCADE,
  FOREIGN KEY (property_id) REFERENCES property(id) ON DELETE SET NULL,
  INDEX idx_owner (player_guid, picked_up_at),
  INDEX idx_active (gobj_db_guid)
);
