-- Native polls must remain bounded as observation history grows. This covering
-- index supports one newest-observation seek per actor without changing which
-- souls, boots, outstanding deliveries or due reviews are eligible.
USE ai_mmo;

ALTER TABLE soul_life_event
  ADD INDEX ix_life_event_runtime_actor_time (
    source_kind,
    source_identity,
    source_boot_id,
    event_kind,
    actor_soul_id,
    observed_at_ms DESC
  ),
  ALGORITHM=INPLACE,
  LOCK=NONE;
