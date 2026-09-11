-- Terminal quarantine for native production whose outcome cannot be proven.
-- This never grants production or delivery credit and never permits replay.
USE ai_mmo;
ALTER TABLE soul_commitment
  MODIFY state ENUM('proposed','accepted','executing','indeterminate','fulfilled','failed','declined','cancelled','expired','quarantined') NOT NULL DEFAULT 'proposed';
CREATE TABLE IF NOT EXISTS soul_craft_production_reconciliation (
  reconciliation_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
  operation_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  commitment_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  outcome ENUM('quarantined_unknown') NOT NULL,
  evidence_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  evidence_json JSON NOT NULL,
  observed_ms BIGINT UNSIGNED NOT NULL,
  created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_craft_reconciliation_operation (operation_id),
  KEY ix_craft_reconciliation_commitment (commitment_id),
  FOREIGN KEY (operation_id) REFERENCES soul_craft_demand_reservation(operation_id),
  FOREIGN KEY (commitment_id) REFERENCES soul_commitment(commitment_id)
) ENGINE=InnoDB;
