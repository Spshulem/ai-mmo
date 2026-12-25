-- Production obligations survive uncertain dispatch and demand refresh.
USE ai_mmo;
CREATE TABLE IF NOT EXISTS soul_craft_demand_reservation (
  operation_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
  commitment_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  demand_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  demand_version BIGINT UNSIGNED NOT NULL,
  item_id INT UNSIGNED NOT NULL,
  output_count INT UNSIGNED NOT NULL,
  intent_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  state ENUM('reserved','produced') NOT NULL DEFAULT 'reserved',
  KEY demand_obligations (demand_id,state),
  FOREIGN KEY (commitment_id) REFERENCES soul_commitment(commitment_id),
  FOREIGN KEY (demand_id) REFERENCES soul_item_demand(demand_id),
  CHECK (output_count>0 AND output_count<=100000)
) ENGINE=InnoDB;
