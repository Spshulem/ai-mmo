-- Link one complete production obligation to one durable native trade.
-- Existing obligations remain reserved; this migration never grants credit.
USE ai_mmo;
ALTER TABLE soul_craft_demand_reservation
  MODIFY state ENUM('reserved','produced','delivered') NOT NULL DEFAULT 'reserved',
  ADD delivery_operation_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
  ADD delivered_ms BIGINT UNSIGNED NULL,
  ADD UNIQUE KEY one_craft_per_delivery (delivery_operation_id);
