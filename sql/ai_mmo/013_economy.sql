-- Player economy: properties, yields, employment, commissions.
-- Spec: ai-mmo Phase 3. Player buys deeds → properties produce daily
-- gold/items → mailed to owner. Player can hire souls as staff (wages
-- vs. yield boost) and commission custom items (LLM-generated).

USE ai_mmo;

-- A property in the world: building / venue / stall / farm.
CREATE TABLE property (
  id              BIGINT PRIMARY KEY AUTO_INCREMENT,
  kind            ENUM('inn','smithy','farm','shop','house','mill','stall','tavern','temple') NOT NULL,
  name            VARCHAR(128) NOT NULL,
  zone            VARCHAR(64) NOT NULL,
  description     TEXT,
  -- Location of the building for visit/teleport
  map             SMALLINT UNSIGNED NOT NULL DEFAULT 0,
  x               FLOAT, y FLOAT, z FLOAT,
  -- Ownership
  owner_kind      ENUM('soul','player','realm') NOT NULL DEFAULT 'soul',
  owner_id        BIGINT NULL,                                -- soul.id or character.guid
  -- Sale state
  for_sale        BOOLEAN NOT NULL DEFAULT TRUE,
  price_copper    BIGINT NOT NULL DEFAULT 100000,             -- 10g default
  -- Base economic output (daily, in copper) before staffing modifier
  base_yield_copper  INT NOT NULL DEFAULT 0,
  base_yield_items   JSON NULL,                               -- [{item:"fresh egg", qty:6}]
  created_at      TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_owner (owner_kind, owner_id),
  INDEX idx_zone  (zone)
);

-- Daily yield log; one row per property per day. Used to mail the owner.
CREATE TABLE property_yield_log (
  id             BIGINT PRIMARY KEY AUTO_INCREMENT,
  property_id    BIGINT NOT NULL,
  day_ts         TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  gold_earned    BIGINT NOT NULL DEFAULT 0,
  items_produced JSON NULL,                                   -- [{item, qty}]
  paid_out       BOOLEAN NOT NULL DEFAULT FALSE,
  FOREIGN KEY (property_id) REFERENCES property(id) ON DELETE CASCADE,
  INDEX idx_prop_day (property_id, day_ts)
);

-- Souls hired to a property by a player (or by another soul). Boosts yield,
-- costs wages.
CREATE TABLE soul_employment (
  id             BIGINT PRIMARY KEY AUTO_INCREMENT,
  property_id    BIGINT NOT NULL,
  soul_id        BIGINT NOT NULL,
  role           VARCHAR(64),                                  -- "smith", "barmaid", "tender"
  wage_copper_day INT NOT NULL DEFAULT 100,                   -- 1 silver default
  hired_at       TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (property_id) REFERENCES property(id) ON DELETE CASCADE,
  FOREIGN KEY (soul_id)     REFERENCES soul(id)     ON DELETE CASCADE,
  UNIQUE KEY u_soul (soul_id),                                -- a soul can hold one job
  INDEX idx_prop (property_id)
);

-- Player-commissioned items. LLM generates flavor + stat hint; we materialize
-- a real item_template + item_instance and mail it to the player.
CREATE TABLE item_commission (
  id             BIGINT PRIMARY KEY AUTO_INCREMENT,
  player_guid    INT NOT NULL,                                -- acore_characters.characters.guid
  request_text   TEXT NOT NULL,                               -- "a sword called Wolfsbane with +5 str"
  cost_copper    BIGINT NOT NULL,
  status         ENUM('pending','crafting','delivered','refunded') NOT NULL DEFAULT 'pending',
  generated_name TEXT NULL,
  generated_lore TEXT NULL,
  generated_stats JSON NULL,
  generated_item_template_entry INT NULL,                     -- created in acore_world.item_template
  ready_at       TIMESTAMP NULL,
  delivered_at   TIMESTAMP NULL,
  created_at     TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_player (player_guid, status)
);
