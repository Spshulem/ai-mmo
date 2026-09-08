# Profession jobs: implementation and verification boundary

The profession planner selects a supported, funded craft from known skills,
known recipes and active demand, retaining inventory reserves. Its output is
intent, not command authority or a production receipt. Inputs must come from an
authenticated native observation path; a structurally valid snapshot alone is
not proof that a recipe or item exists in the realm.

Migration `029_profession_preferences.sql` stores per-soul preferences and
immutable update receipts. The authenticated living-world preference routes are
cohort-bound. Writes check current native identity, learned saved profession
skills, observation age and expected version. Exact retries preserve the result;
competing revisions cannot overwrite a winner. An explicit empty list is valid.

`LIVING_WORLD_PROFESSION_PREFERENCES_ENABLED=1` opts the Lua initializer in for
the existing native evidence cohort. It reads actual learned skills from each
live bot and persists a stable, varied starting preference only when no preference
exists. Keep native evidence enabled and install the migration before opting in.
No skills, items or money are granted. Human takeovers and changed native sessions
are rejected. At most one initialization is in flight and three attempts per
soul per runtime are made; saved choices, including empty choices, are preserved
on restart. Later deliberate preference changes use a new versioned update.

Verified: planner unit cases; preference/route tests; isolated MySQL runs with
20 identical requests, 20 competing revisions, stale/unknown-skill rejection,
immutable receipts and a new-runtime read; Lua initializer tests. SQL fixtures
are separate databases and never modify live characters. None of these tests
certifies completed gathering, crafting, a sale, an enchant or a recipient upgrade.

The store-backed planning entry point loads the persisted preference version.
Uninitialized or explicitly empty preferences produce no job; ordinary preference
ordering guides supported, funded crafts. Plans retain the preference version for
later revalidation, but do not reserve inventory or authorize execution.

Remaining: native recipe/inventory/reserve and demand observation and its connection
to store-backed planning; commitment-backed crafting and gathering dispatch;
native input/output and payment receipts; profession gains and recipient use;
Inspector job/outcome views. The authenticated Inspector now exposes saved
profession choices (including explicit refusal), their revision and timestamp.
Missing records and read failures are distinct; neither is treated as inactivity.
This read-only panel is available for offline souls too and does not certify
current work, earned skill gains, crafted goods or sales. Retain the community scope's economic-loop and
fault-injection acceptance gates. Do not count preferences or emitted plans as
completed jobs.
