-- Additive decision ledger. Native receipts remain the gameplay authority.
CREATE TABLE IF NOT EXISTS soul_authority_decision (
 decision_id CHAR(36) PRIMARY KEY,
 soul_id BIGINT UNSIGNED NOT NULL,
 character_guid INT UNSIGNED NOT NULL,
 player_guid INT UNSIGNED NOT NULL,
 request_hash CHAR(64) NOT NULL,
 snapshot_hash CHAR(64) NOT NULL,
 request_json JSON NOT NULL,
 result_json JSON NULL,
 state ENUM('thinking','ready','claimed','observed','failed') NOT NULL,
 deadline DATETIME(3) NOT NULL,
 created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
 updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
 INDEX soul_authority_active (soul_id,state,deadline),
 INDEX soul_authority_history (soul_id,created_at)
) ENGINE=InnoDB;
