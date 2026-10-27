-- Keep the original authenticated JSON text beside the queryable JSON document.
-- MySQL JSON text rendering can round doubles, invalidating exact evidence hashes.
-- Do not backfill: re-serializing historical JSON cannot recover lost precision.
USE ai_mmo;
ALTER TABLE soul_world_event
  ADD COLUMN payload_exact_text LONGTEXT NULL;
