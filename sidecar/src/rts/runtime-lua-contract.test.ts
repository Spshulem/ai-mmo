import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

describe("RTS Lua failure-atomic runtime contract", () => {
  const runtime = readFileSync(
    resolve(import.meta.dir, "../../../lua/scripts/rts_runtime.lua"),
    "utf8",
  );

  test("retains match state until finish and origin restoration succeed", () => {
    const cleanup = runtime.slice(
      runtime.indexOf("function Runtime.Cleanup"),
      runtime.indexOf("function Runtime.Tick"),
    );
    expect(runtime).toContain("match.cleanup_requested = true");
    expect(runtime).toContain("schedule_cleanup_retry(match)");
    expect(runtime).toContain("verify_pending_restores(match");
    expect(runtime).toContain("if ok then finalize_cleanup(match)");
    expect(cleanup).not.toContain("Runtime.matches[match.match_id] = nil");
    expect(runtime).not.toMatch(/RemoveAll|DespawnAll|global_cleanup/i);
  });

  test("uses capped retry backoff and suppresses ticks during cleanup", () => {
    expect(runtime).toContain("CLEANUP_RETRY_BASE_MS = 1000");
    expect(runtime).toContain("CLEANUP_RETRY_MAX_MS = 15000");
    expect(runtime).toContain("not match.cleanup_requested");
    expect(runtime).toContain("if match.cleanup_requested then return end");
  });

  test("activation failure enters idempotent abort and origin restoration", () => {
    expect(runtime).toContain('Runtime.Cleanup(match, "aborted", "activation_failed")');
    expect(runtime).toContain('terminal_status = match.cleanup_terminal_status');
    expect(runtime).toContain('Bridge.Post("/rts/v2/adapter/restore"');
    expect(runtime).toContain('Bridge.Post("/rts/v2/adapter/restore/ack"');
  });
});
