import { pool } from "../src/db.ts";
import { inspectGameplayCoverage } from "../src/soul-runtime/gameplay-coverage.ts";
const db = pool();
const connection = await db.getConnection();
try {
  await connection.query("START TRANSACTION READ ONLY");
  console.log(JSON.stringify(await inspectGameplayCoverage(connection as unknown as typeof db)));
}
catch { console.error("gameplay_coverage_check_failed"); process.exitCode = 1; }
finally { await connection.rollback(); connection.release(); await db.end(); }
