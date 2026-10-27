import { afterEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";

const REPOSITORY_ROOT = resolve(import.meta.dir, "../../..");
const MIGRATION_RUNNER = join(REPOSITORY_ROOT, "scripts/apply-ai-mmo-migrations.sh");
const SQL_DIRECTORY = join(REPOSITORY_ROOT, "sql/ai_mmo");
const temporaryDirectories: string[] = [];

interface FakeDatabaseState {
  legacyCount: number;
  ledger: Record<string, string>;
  appliedSql: string[];
  failedSql: string[];
}

interface MigrationResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

const FAKE_DOCKER = String.raw`#!/bin/sh
set -eu

state_dir="$FAKE_DB_STATE"
ledger="$state_dir/ledger"

ledger_count() {
  count=0
  while IFS='|' read -r _name _checksum; do
    [ -n "$_name" ] && count=$((count + 1))
  done < "$ledger"
  printf '%s\n' "$count"
}

ledger_get() {
  wanted="$1"
  while IFS='|' read -r ledger_name ledger_checksum; do
    if [ "$ledger_name" = "$wanted" ]; then
      printf '%s\n' "$ledger_checksum"
      return 0
    fi
  done < "$ledger"
  return 1
}

ledger_for_query() {
  while IFS='|' read -r name checksum; do
    case "$query" in
      *"filename='$name'"*)
        printf '%s\n' "$checksum"
        return 0
        ;;
    esac
  done < "$ledger"
  return 0
}

if [ "$1" = "ps" ]; then
  printf '%s\n' "$DB_CONTAINER"
  exit 0
fi
[ "$1" = "exec" ] || exit 64

while [ "$#" -gt 0 ] && [ "$1" != "mysql" ]; do shift; done
[ "$#" -gt 0 ] || exit 65
shift
query=""
database=""
while [ "$#" -gt 0 ]; do
  if [ "$1" = "-e" ]; then
    query="$2"
    break
  fi
  if [ "$1" = "ai_mmo" ]; then
    database="$1"
  fi
  shift
done

if [ -n "$query" ]; then
  case "$query" in
    *"SELECT COUNT(*) FROM schema_migration"*) ledger_count ;;
    *"information_schema.tables"*) cat "$state_dir/legacy_count" ;;
    *"SELECT checksum_sha256 FROM schema_migration"*)
      ledger_for_query
      ;;
    *"INSERT INTO schema_migration"*)
      filename=$(printf '%s\n' "$query" | awk -F"'" '{print $2}')
      checksum=$(printf '%s\n' "$query" | awk -F"'" '{print $4}')
      if ! ledger_get "$filename" >/dev/null; then
        printf '%s|%s\n' "$filename" "$checksum" >> "$ledger"
      fi
      ;;
  esac
  exit 0
fi

marker="unmarked"
failed=0
has_explicit_database=0
requires_database=0
while IFS= read -r line || [ -n "$line" ]; do
  case "$line" in
    "-- MIGRATION:"*)
      old_ifs="$IFS"
      IFS=":"
      set -- $line
      IFS="$old_ifs"
      marker="$2"
      ;;
    "USE ai_mmo;"*) has_explicit_database=1 ;;
    *"CREATE TABLE"*|*"ALTER TABLE"*) requires_database=1 ;;
    *FAIL_MIGRATION*) failed=1 ;;
  esac
done
if [ "$requires_database" = 1 ] && [ -z "$database" ] && [ "$has_explicit_database" != 1 ]; then
  printf 'ERROR 1046 (3D000): No database selected\n' >&2
  exit 46
fi
if [ "$failed" = 1 ]; then
  printf '%s\n' "$marker" >> "$state_dir/failed_sql"
  printf 'simulated migration failure: %s\n' "$marker" >&2
  exit 42
fi
printf '%s\n' "$marker" >> "$state_dir/applied_sql"
`;

const fixtureMigrations: Record<string, string> = {
  "001_init.sql": "-- MIGRATION:001_init.sql\nCREATE TABLE IF NOT EXISTS alpha (id INT);\n",
  "002_additive.sql": "-- MIGRATION:002_additive.sql\nALTER TABLE alpha ADD COLUMN IF NOT EXISTS value INT;\n",
  "018_schema_migrations.sql": "-- MIGRATION:018_schema_migrations.sql\nUSE ai_mmo;\nCREATE TABLE IF NOT EXISTS schema_migration (filename VARCHAR(255) PRIMARY KEY);\n",
  "020_rts_v2.sql": "-- MIGRATION:020_rts_v2.sql\nCREATE TABLE IF NOT EXISTS rts_v2_match (id CHAR(36) PRIMARY KEY);\n",
};

function nonemptyLines(path: string): string[] {
  return readFileSync(path, "utf8").split(/\r?\n/).filter(Boolean);
}

function readState(path: string): FakeDatabaseState {
  const ledger = Object.fromEntries(nonemptyLines(join(path, "ledger")).map((line) => {
    const separator = line.indexOf("|");
    return [line.slice(0, separator), line.slice(separator + 1)];
  }));
  return {
    legacyCount: Number(readFileSync(join(path, "legacy_count"), "utf8")),
    ledger,
    appliedSql: nonemptyLines(join(path, "applied_sql")),
    failedSql: nonemptyLines(join(path, "failed_sql")),
  };
}

function appliedMigrations(output: string): string[] {
  return [...output.matchAll(/^APPLY (.+)$/gm)].map((match) => match[1]!);
}

function makeHarness(options: { legacyCount?: number; migrations?: Record<string, string> } = {}) {
  const root = mkdtempSync(join(tmpdir(), "ai-mmo-migrations-"));
  temporaryDirectories.push(root);
  const scripts = join(root, "scripts");
  const sql = join(root, "sql/ai_mmo");
  const bin = join(root, "bin");
  mkdirSync(scripts, { recursive: true });
  mkdirSync(sql, { recursive: true });
  mkdirSync(bin, { recursive: true });
  copyFileSync(MIGRATION_RUNNER, join(scripts, "apply-ai-mmo-migrations.sh"));
  chmodSync(join(scripts, "apply-ai-mmo-migrations.sh"), 0o755);
  const migrations = options.migrations ?? fixtureMigrations;
  for (const [filename, contents] of Object.entries(migrations)) {
    writeFileSync(join(sql, filename), contents);
  }
  const docker = join(bin, "docker");
  writeFileSync(docker, FAKE_DOCKER);
  chmodSync(docker, 0o755);
  const statePath = join(root, "fake-database");
  mkdirSync(statePath);
  writeFileSync(join(statePath, "legacy_count"), String(options.legacyCount ?? 0));
  writeFileSync(join(statePath, "ledger"), "");
  writeFileSync(join(statePath, "applied_sql"), "");
  writeFileSync(join(statePath, "failed_sql"), "");

  return {
    root,
    sql,
    statePath,
    state: () => readState(statePath),
    writeMigration: (filename: string, contents: string) => writeFileSync(join(sql, filename), contents),
    run: (...args: string[]): MigrationResult => {
      const result = spawnSync("bash", [join(scripts, "apply-ai-mmo-migrations.sh"), ...args], {
        encoding: "utf8",
        env: {
          ...process.env,
          PATH: `${bin}:${process.env.PATH ?? ""}`,
          DB_CONTAINER: "ac-pb-database",
          FAKE_DB_STATE: statePath,
          MYSQL_ROOT_PW: "not-a-real-secret",
        },
      });
      return { status: result.status, stdout: result.stdout, stderr: result.stderr };
    },
  };
}

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

describe("ordered AI MMO migration runner", () => {
  test("fresh install applies every migration in lexical order and then skips matching checksums", () => {
    const harness = makeHarness();
    const names = Object.keys(fixtureMigrations).sort();

    const first = harness.run();
    expect(first.status).toBe(0);
    expect(appliedMigrations(first.stdout)).toEqual(names);
    expect(Object.keys(harness.state().ledger).sort()).toEqual(names);
    for (const checksum of Object.values(harness.state().ledger)) {
      expect(checksum).toMatch(/^[a-f0-9]{64}$/);
    }
    // 018 is first bootstrapped to create the ledger, then participates in the
    // same ordered/checksummed migration stream as every other file.
    expect(harness.state().appliedSql).toEqual(["018_schema_migrations.sql", ...names]);

    const second = harness.run();
    expect(second.status).toBe(0);
    expect(appliedMigrations(second.stdout)).toEqual([]);
    for (const name of names) expect(second.stdout).toContain(`SKIP  ${name}`);
  }, 20_000);

  test("legacy upgrade fails closed until an audited baseline is explicit", () => {
    const harness = makeHarness({ legacyCount: 7 });
    const withoutBaseline = harness.run();
    expect(withoutBaseline.status).not.toBe(0);
    expect(withoutBaseline.stderr).toContain("existing AI MMO schema has no migration ledger");
    expect(harness.state().ledger).toEqual({});

    const baseline = harness.run("--baseline-through", "001_init.sql");
    expect(baseline.status).toBe(0);
    expect(appliedMigrations(baseline.stdout)).toEqual(Object.keys(fixtureMigrations).sort().slice(1));
    expect(Object.keys(harness.state().ledger).sort()).toEqual(Object.keys(fixtureMigrations).sort());
  }, 20_000);

  test("changed migration content fails checksum verification without rewriting history", () => {
    const harness = makeHarness();
    expect(harness.run().status).toBe(0);
    const recorded = harness.state().ledger["002_additive.sql"]!;
    const changed = `${fixtureMigrations["002_additive.sql"]!}-- changed after apply\n`;
    harness.writeMigration("002_additive.sql", changed);

    const result = harness.run();
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("checksum mismatch for 002_additive.sql");
    expect(harness.state().ledger["002_additive.sql"]).toBe(recorded);
    expect(recorded).not.toBe(createHash("sha256").update(changed).digest("hex"));
  }, 20_000);

  test("a failed migration never advances the ledger and its idempotent retry succeeds", () => {
    const migrations = {
      ...fixtureMigrations,
      "002_additive.sql": "-- MIGRATION:002_additive.sql\nFAIL_MIGRATION;\n",
    };
    const harness = makeHarness({ migrations });
    const failed = harness.run();
    expect(failed.status).not.toBe(0);
    expect(harness.state().failedSql).toEqual(["002_additive.sql"]);
    expect(harness.state().ledger["001_init.sql"]).toBeDefined();
    expect(harness.state().ledger["002_additive.sql"]).toBeUndefined();
    expect(harness.state().ledger["018_schema_migrations.sql"]).toBeUndefined();

    harness.writeMigration("002_additive.sql", fixtureMigrations["002_additive.sql"]!);
    const retry = harness.run();
    expect(retry.status).toBe(0);
    expect(appliedMigrations(retry.stdout)).toEqual(Object.keys(fixtureMigrations).sort().slice(1));
    expect(Object.keys(harness.state().ledger).sort()).toEqual(Object.keys(fixtureMigrations).sort());
  }, 20_000);
});

describe("production migration schema readiness", () => {
  test("the checked-in runner is valid shell and migrations are a complete ordered 001-043 stream", () => {
    const syntax = spawnSync("bash", ["-n", MIGRATION_RUNNER], { encoding: "utf8" });
    expect(syntax.status).toBe(0);
    const runner = readFileSync(MIGRATION_RUNNER, "utf8");
    expect(runner).toContain("019_playerbot_name_normalization.sql");
    expect(runner).toContain("stop $WORLDSERVER_CONTAINER before applying pending migration 019");
    const names = readdirSync(SQL_DIRECTORY)
      .filter((name) => /^\d{3}_.+\.sql$/.test(name))
      .sort();
    expect(names.map((name) => Number(name.slice(0, 3)))).toEqual(
      Array.from({ length: 43 }, (_, index) => index + 1),
    );
    expect(basename(names.at(-1)!)).toBe("043_snapshot_history_seek.sql");
    const initializer = readFileSync(join(REPOSITORY_ROOT, "scripts/initialize-playerbots-db.sh"), "utf8");
    expect(initializer).toContain("apply-ai-mmo-migrations.sh");
    expect(initializer).toContain("024_population_scale_budget.sql");
    expect(initializer).toContain("soul_activity_event");
    expect(initializer).toContain("demo_acceptance_evidence");
    expect(initializer).toContain("table_exists ai_mmo model_budget_daily");
    const health = readFileSync(join(REPOSITORY_ROOT, "sidecar/src/routes/health.ts"), "utf8");
    expect(health).toContain('revision !== "026_soul_duel_commitments.sql"');
    expect(health).toContain('revision !== "041_continuous_soul_execution_leases.sql"');
    expect(health).toContain('revision !== "042_continuous_soul_runtime_indexes.sql"');
    expect(health).toContain('revision !== "043_snapshot_history_seek.sql"');
    const snapshotIndex = readFileSync(join(SQL_DIRECTORY, "043_snapshot_history_seek.sql"), "utf8");
    expect(snapshotIndex).toContain("observed_at_ms DESC");
    expect(snapshotIndex).toContain("ALGORITHM=INPLACE");
    expect(snapshotIndex).toContain("LOCK=NONE");
    const budgetSql = readFileSync(join(SQL_DIRECTORY, "024_population_scale_budget.sql"), "utf8");
    expect(budgetSql).toMatch(/CREATE TABLE IF NOT EXISTS model_budget_daily/i);
    expect(budgetSql).toMatch(/budget_day\s+DATE NOT NULL/i);
  });

  test("craft demand obligations retain durable identity and demand linkage", () => {
    const sql = readFileSync(join(SQL_DIRECTORY, "031_craft_demand_reservation.sql"), "utf8");
    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS soul_craft_demand_reservation/i);
    expect(sql).toMatch(/operation_id CHAR\(36\).*PRIMARY KEY/i);
    expect(sql).toMatch(/intent_hash CHAR\(64\).*NOT NULL/i);
    expect(sql).toMatch(/state ENUM\('reserved','produced'\) NOT NULL DEFAULT 'reserved'/i);
    expect(sql).toMatch(/FOREIGN KEY \(commitment_id\) REFERENCES soul_commitment\(commitment_id\)/i);
    expect(sql).toMatch(/FOREIGN KEY \(demand_id\) REFERENCES soul_item_demand\(demand_id\)/i);
    expect(sql).toMatch(/CHECK \(output_count>0 AND output_count<=100000\)/i);
  });

  test("the ledger and RTS v2 schema expose every persistence surface used by the service", () => {
    const ledgerSql = readFileSync(join(SQL_DIRECTORY, "018_schema_migrations.sql"), "utf8");
    expect(ledgerSql).toMatch(/CREATE TABLE IF NOT EXISTS schema_migration/i);
    expect(ledgerSql).toMatch(/checksum_sha256\s+CHAR\(64\)/i);
    expect(ledgerSql).toMatch(/filename\s+VARCHAR\(255\)\s+NOT NULL PRIMARY KEY/i);

    const rtsSql = readFileSync(join(SQL_DIRECTORY, "020_rts_v2.sql"), "utf8");
    const requiredTables = [
      "rts_v2_blueprint", "rts_v2_match", "rts_v2_arena_lease",
      "rts_v2_participant", "rts_v2_team_state", "rts_v2_entity",
      "rts_v2_command", "rts_v2_event", "rts_v2_snapshot",
      "rts_v2_ai_plan", "rts_v2_runtime_server", "rts_v2_runtime_event",
      "rts_v2_runtime_command", "rts_v2_metric_sample",
    ];
    for (const table of requiredTables) {
      expect(rtsSql).toMatch(new RegExp(`CREATE TABLE IF NOT EXISTS ${table}\\s*\\(`, "i"));
    }
    expect(rtsSql).toMatch(/PRIMARY KEY \(match_id, command_id\)/i);
    expect(rtsSql).toMatch(/PRIMARY KEY \(match_id, epoch, sequence\)/i);
    expect(rtsSql).toMatch(/PRIMARY KEY \(match_id, epoch, state_version\)/i);
    expect(rtsSql).toMatch(/checksum\s+CHAR\(64\)/i);
    expect(rtsSql).toMatch(/CHECK \(food_used \+ food_reserved <= food_cap\)/i);
    expect(rtsSql).toMatch(/'building', 'shrine'/i);
    expect(rtsSql).toMatch(/UNIQUE KEY uq_rts_v2_runtime_event_sequence/i);
    expect(rtsSql).toMatch(/UNIQUE KEY uq_rts_v2_runtime_command_id/i);
    const activitySql = readFileSync(join(SQL_DIRECTORY, "021_soul_activity.sql"), "utf8");
    expect(activitySql).toMatch(/CREATE TABLE IF NOT EXISTS soul_activity_event/i);
    expect(activitySql).toMatch(/CREATE TABLE IF NOT EXISTS demo_acceptance_evidence/i);
    const populationSql = readFileSync(join(SQL_DIRECTORY, "022_living_player_population.sql"), "utf8");
    expect(populationSql).toMatch(/CREATE TABLE IF NOT EXISTS soul_player_profile/i);
    expect(populationSql).toMatch(/CREATE TABLE IF NOT EXISTS soul_population_state/i);
    expect(populationSql).toMatch(/CREATE TABLE IF NOT EXISTS soul_public_chat_state/i);
    const deliverySql = readFileSync(join(SQL_DIRECTORY, "023_public_chat_delivery.sql"), "utf8");
    expect(deliverySql).toMatch(/CREATE TABLE IF NOT EXISTS soul_public_chat_delivery/i);
    expect(deliverySql).toMatch(/CREATE TABLE IF NOT EXISTS soul_public_chat_message/i);
    expect(deliverySql).toMatch(/UNIQUE KEY uq_public_chat_delivery_slot/i);
  });
});
