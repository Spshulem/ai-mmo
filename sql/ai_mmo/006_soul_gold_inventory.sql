-- Phase 3 economy primitives: gold pool and simple inventory per soul.
-- Used by /npc/trade negotiation and the daily production sim (later).

USE ai_mmo;

CREATE TABLE soul_gold (
  soul_id   BIGINT PRIMARY KEY,
  copper    BIGINT NOT NULL DEFAULT 5000,           -- 50 silver default
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  FOREIGN KEY (soul_id) REFERENCES soul(id) ON DELETE CASCADE
);

CREATE TABLE soul_inventory (
  id         BIGINT PRIMARY KEY AUTO_INCREMENT,
  soul_id    BIGINT NOT NULL,
  item_name  VARCHAR(128) NOT NULL,
  quantity   INT NOT NULL DEFAULT 1,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  FOREIGN KEY (soul_id) REFERENCES soul(id) ON DELETE CASCADE,
  INDEX idx_soul_item (soul_id, item_name)
);

-- Seed: every existing soul gets the default 50 silver pool.
INSERT INTO soul_gold (soul_id, copper)
  SELECT id, 5000 FROM soul
  ON DUPLICATE KEY UPDATE copper = copper;

-- Crude initial inventory by occupation keyword. Editable later via the
-- generate-souls script + LLM. For now, give a few souls a believable item.
INSERT INTO soul_inventory (soul_id, item_name, quantity)
  SELECT s.id, 'fresh egg', 12
  FROM soul s
  WHERE LOWER(JSON_UNQUOTE(JSON_EXTRACT(s.persona_json, '$.occupation'))) LIKE '%egg%';

INSERT INTO soul_inventory (soul_id, item_name, quantity)
  SELECT s.id, 'loaf of bread', 6
  FROM soul s
  WHERE LOWER(JSON_UNQUOTE(JSON_EXTRACT(s.persona_json, '$.occupation'))) LIKE '%bake%'
     OR LOWER(JSON_UNQUOTE(JSON_EXTRACT(s.persona_json, '$.occupation'))) LIKE '%pie%';

INSERT INTO soul_inventory (soul_id, item_name, quantity)
  SELECT s.id, 'iron dagger', 2
  FROM soul s
  WHERE LOWER(JSON_UNQUOTE(JSON_EXTRACT(s.persona_json, '$.occupation'))) LIKE '%smith%';
