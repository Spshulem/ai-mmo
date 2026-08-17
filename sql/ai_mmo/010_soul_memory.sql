-- Per-soul memory of conversations with OTHER souls (not the player).
-- Currently soul-to-soul exchanges are ephemeral; this lets souls remember
-- what they said to each other and reference it later.
--
-- Used by extended /soul/interaction (multi-turn) and surfaced in
-- /npc/talk for the soul's prior context with their community.

USE ai_mmo;

CREATE TABLE soul_memory (
  id              BIGINT PRIMARY KEY AUTO_INCREMENT,
  src_soul_id     BIGINT NOT NULL,        -- whose memory this row is
  other_soul_id   BIGINT NOT NULL,        -- the other party in the convo
  speaker_is_self BOOLEAN NOT NULL,        -- true = src said it, false = other said it
  content         TEXT NOT NULL,
  embedding       JSON NULL,
  ts              TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (src_soul_id)   REFERENCES soul(id) ON DELETE CASCADE,
  FOREIGN KEY (other_soul_id) REFERENCES soul(id) ON DELETE CASCADE,
  INDEX idx_pair_ts (src_soul_id, other_soul_id, ts)
);
