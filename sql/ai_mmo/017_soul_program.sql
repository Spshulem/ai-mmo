-- Compiled behavior programs (Phase 3 — LLM-as-compiler).
--
-- The /soul/program route emits a validated SoulBehaviorProgram (objective,
-- zone plan, mod-playerbots strategy toggles, persona dispositions, Tier-1
-- reaction rules, recompile triggers) for an adventurer soul. We persist the
-- latest program per soul so the deterministic translator + Lua can apply it
-- to the Playerbot at runtime WITHOUT another LLM call. The LLM recompiles only
-- when a recompile trigger fires (goal met, died repeatedly, leveled, new zone,
-- world event, or the daily tick).
--
-- This is the artifact that keeps control on our side: it's inspectable,
-- overridable by hand, and bounded by the allowlisted DSL vocabulary.

USE ai_mmo;

CREATE TABLE soul_program (
  soul_id       BIGINT PRIMARY KEY,
  program_json  JSON NOT NULL,           -- the validated SoulBehaviorProgram
  compiled_at   TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  `trigger`     VARCHAR(32) NULL,        -- what prompted this (re)compile
  model         VARCHAR(64) NULL,        -- which model compiled it
  FOREIGN KEY (soul_id) REFERENCES soul(id) ON DELETE CASCADE
);
