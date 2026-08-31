-- Delivery-acknowledged public chat reservations and 24-hour duplicate history.
USE ai_mmo;

CREATE TABLE IF NOT EXISTS soul_public_chat_delivery (
  delivery_id       CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  reservation_slot  TINYINT UNSIGNED NOT NULL DEFAULT 1,
  soul_id            BIGINT NOT NULL,
  channel_name       VARCHAR(16) NOT NULL,
  zone_id            INT UNSIGNED NULL,
  speaker_name       VARCHAR(96) NOT NULL,
  humans_online      INT UNSIGNED NOT NULL DEFAULT 0,
  message_hash       CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL,
  tokens_in          INT UNSIGNED NULL,
  tokens_out         INT UNSIGNED NULL,
  created_at         TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  expires_at         TIMESTAMP(3) NOT NULL,
  PRIMARY KEY (delivery_id),
  UNIQUE KEY uq_public_chat_delivery_slot (reservation_slot),
  KEY idx_public_chat_delivery_expiry (expires_at),
  CONSTRAINT fk_public_chat_delivery_soul FOREIGN KEY (soul_id)
    REFERENCES soul(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS soul_public_chat_message (
  id              BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  soul_id         BIGINT NOT NULL,
  delivered_at    TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  channel_name    VARCHAR(16) NOT NULL,
  zone_id         INT UNSIGNED NULL,
  message_hash    CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  PRIMARY KEY (id),
  KEY idx_public_chat_message_hash (message_hash, delivered_at),
  KEY idx_public_chat_message_soul (soul_id, delivered_at),
  KEY idx_public_chat_message_zone (zone_id, delivered_at),
  CONSTRAINT fk_public_chat_message_soul FOREIGN KEY (soul_id)
    REFERENCES soul(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
