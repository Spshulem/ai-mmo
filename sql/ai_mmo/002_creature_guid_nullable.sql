-- Allow soul.creature_guid and creature_entry to be NULL so souls can
-- be persisted before spawn placement. Phase 1 of generation populates
-- personas; spawn placement (creature.guid + template entry assignment in
-- acore_world) happens separately.

USE ai_mmo;

ALTER TABLE soul MODIFY COLUMN creature_guid INT NULL UNIQUE;
ALTER TABLE soul MODIFY COLUMN creature_entry INT NULL;
