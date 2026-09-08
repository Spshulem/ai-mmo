-- Demand is observed intent, never payment, inventory reservation or production.
USE ai_mmo;
CREATE TABLE IF NOT EXISTS soul_item_demand (
  soul_id BIGINT UNSIGNED NOT NULL,
  item_id INT UNSIGNED NOT NULL,
  demand_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  version BIGINT UNSIGNED NOT NULL,
  remaining INT UNSIGNED NOT NULL,
  observed_ms BIGINT UNSIGNED NOT NULL,
  expires_ms BIGINT UNSIGNED NOT NULL,
  boot_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  character_guid INT UNSIGNED NOT NULL,
  generation BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (soul_id,item_id),
  UNIQUE KEY demand_identity (demand_id)
) ENGINE=InnoDB;
CREATE TABLE IF NOT EXISTS soul_item_demand_event (
  event_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
  payload_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  result_json JSON NOT NULL
) ENGINE=InnoDB;
