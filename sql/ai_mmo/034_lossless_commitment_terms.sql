-- Preserve exact proposal terms independently of MySQL's JSON number rendering.
-- Historical records remain unchanged and retain their original integrity checks.
USE ai_mmo;
ALTER TABLE soul_commitment
  ADD COLUMN proposal_exact_text LONGTEXT NULL;
