import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { canTransition, isLiveMatchStatus } from "./lifecycle.ts";
import { planReconciliation } from "./reconcile.ts";
import { runtimeActionPayload } from "../routes/rts-runtime.ts";

function decodeActions(payload: string): string[][] {
  return payload.split(",").filter(Boolean).map((row) =>
    row.split("~").map((value) => decodeURIComponent(value)));
}

describe("RTS lifecycle recovery policy", () => {
  test("allows only the persisted production state graph", () => {
    expect(canTransition("pending", "provisioning")).toBeTrue();
    expect(canTransition("provisioning", "active")).toBeTrue();
    expect(canTransition("active", "finishing")).toBeTrue();
    expect(canTransition("finishing", "completed")).toBeTrue();
    expect(canTransition("active", "recovering")).toBeTrue();
    expect(canTransition("recovering", "active")).toBeTrue();
    expect(canTransition("completed", "active")).toBeFalse();
    expect(isLiveMatchStatus("recovering")).toBeTrue();
    expect(isLiveMatchStatus("aborted")).toBeFalse();
  });

  test("resumes a valid epoch, respawns missing entities, and removes stale orphans", () => {
    const plan = planReconciliation(
      [
        { matchId: "live", epoch: 3, status: "recovering", cleanupState: "pending" },
        { matchId: "done", epoch: 1, status: "completed", cleanupState: "running" },
      ],
      [
        { entityId: "a", matchId: "live", epoch: 3, nativeGuid: null, blueprintId: "worker", teamId: "team_a", state: "active" },
        { entityId: "b", matchId: "live", epoch: 3, nativeGuid: "22", blueprintId: "tower", teamId: "team_a", state: "active" },
      ],
      [
        { entityId: "a", matchId: "live", epoch: 3, nativeGuid: "11" },
        { entityId: "stale", matchId: "live", epoch: 2, nativeGuid: "99" },
        { entityId: "ghost", matchId: "unknown", epoch: 1, nativeGuid: "100" },
      ],
    );
    expect(plan.actions).toContainEqual({
      type: "bind_entity", matchId: "live", epoch: 3, entityId: "a", nativeGuid: "11",
    });
    expect(plan.actions).toContainEqual({
      type: "spawn_entity", matchId: "live", epoch: 3, entityId: "b", blueprintId: "tower", teamId: "team_a",
    });
    expect(plan.actions.filter((action) => action.type === "despawn_entity")).toHaveLength(2);
    expect(plan.actions).toContainEqual({ type: "resume_match", matchId: "live", epoch: 3 });
    expect(plan.actions).toContainEqual({ type: "cleanup_match", matchId: "done", epoch: 1, reason: "incomplete_cleanup" });
    expect(plan.orphanCount).toBe(2);
    expect(plan.missingCount).toBe(1);
    const wireActions = decodeActions(runtimeActionPayload(plan.actions));
    expect(wireActions).toContainEqual([
      "bind_entity", "live", "3", "a", "11", "", "", "",
    ]);
    expect(wireActions).toContainEqual([
      "spawn_entity", "live", "3", "b", "", "tower", "team_a", "",
    ]);
    expect(wireActions.every((row) => row.length === 8)).toBeTrue();
  });

  test("restart reconciliation has an explicit outcome for every persisted state", () => {
    const statuses = [
      "pending", "provisioning", "active", "finishing", "recovering",
      "completed", "expired", "aborted",
    ] as const;
    const plan = planReconciliation(
      statuses.map((status, index) => ({
        matchId: `state-${index}`, epoch: index + 1, status, cleanupState: "pending",
      })),
      [],
      [],
    );
    expect(plan.actions.filter((action) => action.type === "resume_match").map((action) => action.matchId))
      .toEqual(["state-1", "state-2", "state-4"]);
    expect(plan.actions.filter((action) => action.type === "cleanup_match").map((action) => action.matchId))
      .toEqual(["state-3", "state-5", "state-6", "state-7"]);
    expect(plan.actions.some((action) => action.matchId === "state-0")).toBeFalse();
  });

  test("the live RTS bridge sheds outages within a bounded latency budget and never shells out", () => {
    const bootstrap = readFileSync(new URL("../../../lua/scripts/00_bootstrap.lua", import.meta.url), "utf8");
    const bridge = readFileSync(new URL("../../../lua/scripts/rts_bridge.lua", import.meta.url), "utf8");
    const runtime = readFileSync(new URL("../../../lua/scripts/rts_runtime.lua", import.meta.url), "utf8");
    expect(bootstrap).toContain("AI_MMO.HTTP_MAX_INFLIGHT = 8");
    expect(bootstrap).toContain("AI_MMO.HTTP_TIMEOUT_MS = 6500");
    expect(bootstrap).toContain('error = "local_backpressure"');
    expect(bootstrap).toContain('error = "timeout"');
    expect(bridge).toContain("sidecar_post_async");
    expect(runtime).toContain("Bridge.Post");
    for (const source of [bridge, runtime]) {
      expect(source).not.toContain("AI_MMO.sidecar_post(");
      expect(source).not.toContain("io.popen");
      expect(source).not.toContain("curl ");
    }
  });
});
