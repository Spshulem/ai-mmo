import type { MatchStatus } from "./simulation.ts";

export interface ExpectedNativeEntity {
  entityId: string;
  matchId: string;
  epoch: number;
  nativeGuid: string | null;
  blueprintId: string;
  teamId: string | null;
  state: "constructing" | "active" | "dead" | "depleted";
}

export interface ReportedNativeEntity {
  nativeGuid: string;
  matchId: string;
  epoch: number;
  entityId: string;
}

export interface RecoverableMatch {
  matchId: string;
  epoch: number;
  status: MatchStatus;
  cleanupState: string;
}

export type ReconcileAction =
  | { type: "resume_match"; matchId: string; epoch: number }
  | { type: "spawn_entity"; matchId: string; epoch: number; entityId: string; blueprintId: string; teamId: string | null }
  | { type: "bind_entity"; matchId: string; epoch: number; entityId: string; nativeGuid: string }
  | { type: "despawn_entity"; matchId: string; epoch: number; entityId: string; nativeGuid: string; reason: string }
  | { type: "cleanup_match"; matchId: string; epoch: number; reason: string };

export interface ReconcilePlan {
  actions: ReconcileAction[];
  orphanCount: number;
  missingCount: number;
  resumableCount: number;
}

const RESUMABLE = new Set<MatchStatus>(["provisioning", "active", "recovering"]);
const TERMINAL = new Set<MatchStatus>(["completed", "expired", "aborted"]);

export function planReconciliation(
  matches: readonly RecoverableMatch[],
  expected: readonly ExpectedNativeEntity[],
  reported: readonly ReportedNativeEntity[],
): ReconcilePlan {
  const actions: ReconcileAction[] = [];
  const matchById = new Map(matches.map((match) => [match.matchId, match]));
  const expectedByIdentity = new Map(expected.map((entity) => [
    `${entity.matchId}:${entity.epoch}:${entity.entityId}`,
    entity,
  ]));
  const reportedByIdentity = new Map(reported.map((entity) => [
    `${entity.matchId}:${entity.epoch}:${entity.entityId}`,
    entity,
  ]));
  let orphanCount = 0;
  let missingCount = 0;
  let resumableCount = 0;

  for (const entity of reported) {
    const match = matchById.get(entity.matchId);
    const key = `${entity.matchId}:${entity.epoch}:${entity.entityId}`;
    const expectedEntity = expectedByIdentity.get(key);
    if (!match || match.epoch !== entity.epoch || TERMINAL.has(match.status) || !expectedEntity ||
        expectedEntity.state === "dead" || expectedEntity.state === "depleted") {
      orphanCount += 1;
      actions.push({
        type: "despawn_entity",
        matchId: entity.matchId,
        epoch: entity.epoch,
        entityId: entity.entityId,
        nativeGuid: entity.nativeGuid,
        reason: !match ? "unknown_match" : match.epoch !== entity.epoch ? "stale_epoch" : "not_live",
      });
      continue;
    }
    if (expectedEntity.nativeGuid === null) {
      actions.push({
        type: "bind_entity",
        matchId: entity.matchId,
        epoch: entity.epoch,
        entityId: entity.entityId,
        nativeGuid: entity.nativeGuid,
      });
    } else if (expectedEntity.nativeGuid !== entity.nativeGuid) {
      orphanCount += 1;
      actions.push({
        type: "despawn_entity",
        matchId: entity.matchId,
        epoch: entity.epoch,
        entityId: entity.entityId,
        nativeGuid: entity.nativeGuid,
        reason: "native_guid_mismatch",
      });
    }
  }

  for (const entity of expected) {
    const match = matchById.get(entity.matchId);
    const key = `${entity.matchId}:${entity.epoch}:${entity.entityId}`;
    if (!match || !RESUMABLE.has(match.status) || entity.state === "dead" || entity.state === "depleted") continue;
    if (!reportedByIdentity.has(key)) {
      missingCount += 1;
      actions.push({
        type: "spawn_entity",
        matchId: entity.matchId,
        epoch: entity.epoch,
        entityId: entity.entityId,
        blueprintId: entity.blueprintId,
        teamId: entity.teamId,
      });
    }
  }

  for (const match of matches) {
    if (RESUMABLE.has(match.status)) {
      resumableCount += 1;
      actions.push({ type: "resume_match", matchId: match.matchId, epoch: match.epoch });
    } else if ((match.status === "finishing" || TERMINAL.has(match.status)) && match.cleanupState !== "complete") {
      actions.push({ type: "cleanup_match", matchId: match.matchId, epoch: match.epoch, reason: "incomplete_cleanup" });
    }
  }

  actions.sort((a, b) => {
    const priority: Record<ReconcileAction["type"], number> = {
      despawn_entity: 0, bind_entity: 1, spawn_entity: 2, cleanup_match: 3, resume_match: 4,
    };
    return priority[a.type] - priority[b.type] || a.matchId.localeCompare(b.matchId) || a.type.localeCompare(b.type);
  });
  return { actions, orphanCount, missingCount, resumableCount };
}
