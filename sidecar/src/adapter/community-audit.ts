// Private synthetic-public delivery evidence (port of lua/scripts/08_community_audit.lua).
// No model calls, world actions, whispers or human text. Seven fixed daily slots
// (`ai-mmo-community-chat-<day % 7>.jsonl`, first line `{"audit_day":N}`, then one
// JSON record per delivered line); data lives outside Git.
//
// The directory comes from AI_MMO_COMMUNITY_AUDIT_DIR. Capture is enabled only
// when that directory holds the gate file `ai-mmo-community-audit.enabled`
// (checked once, like the Lua script at load).

import { appendFileSync, chmodSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const AUDIT_GATE_FILE = "ai-mmo-community-audit.enabled";
export const AUDIT_MAX_ROWS = 4000;
export const AUDIT_MAX_ROOTS = 500;
export const AUDIT_MAX_PER_ROOT = 8;
const MAX_LINE_BYTES = 8192;
const PURGE_EVERY_MS = 300_000;

export interface AuditRecord {
  delivery_id: string;
  root_id: string;
  /** '' for a root line. */
  parent_id: string;
  actor: number;
  depth: number;
  scope: string;
  text: string;
  /** Unix seconds. */
  at: number;
  safe: boolean;
  offer: boolean;
}

function uuid(value: unknown): value is string {
  return typeof value === "string" && value.length === 36 && /^[0-9a-f-]+$/.test(value);
}

function headerDay(header: string | undefined): number | null {
  const m = header?.match(/^\{"audit_day":(\d+)\}$/);
  return m ? Number(m[1]) : null;
}

export interface CommunityAuditOptions {
  /** Directory for the slots and the gate file; null/undefined = disabled. */
  dir: string | null | undefined;
  /** Clock in ms (default Date.now). */
  now?: () => number;
  log?: (line: string) => void;
}

export class CommunityAudit {
  readonly enabled: boolean;
  day: number | null = null;
  roots = new Map<string, number>();
  ids = new Map<string, string>();
  rootCount = 0;
  rows = 0;
  blocked = false;
  private readonly dir: string;
  private readonly now: () => number;
  private readonly log: (line: string) => void;

  constructor(options: CommunityAuditOptions) {
    this.dir = options.dir ?? "";
    this.now = options.now ?? Date.now;
    this.log = options.log ?? ((line) => console.log(line));
    this.enabled = this.dir !== "" && existsSync(join(this.dir, AUDIT_GATE_FILE));
  }

  path(day: number): string {
    return join(this.dir, `ai-mmo-community-chat-${day % 7}.jsonl`);
  }

  private seconds(): number {
    return Math.floor(this.now() / 1000);
  }

  private reset(day: number): void {
    this.day = day;
    this.roots = new Map();
    this.ids = new Map();
    this.rootCount = 0;
    this.rows = 0;
    this.blocked = false;
    const file = this.path(day);
    let lines: string[] | null = null;
    try {
      lines = readFileSync(file, "utf8").split("\n");
      // A trailing newline is not a row (Lua's lines() never yields it).
      if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
    } catch {
      lines = null;
    }
    const header = lines?.[0];
    const prior = headerDay(header);
    if (lines && prior === day) {
      for (const line of lines.slice(1)) {
        const root = line.match(/"root_id"\s*:\s*"([0-9a-f-]+)"/)?.[1];
        const id = line.match(/"delivery_id"\s*:\s*"([0-9a-f-]+)"/)?.[1];
        this.rows += 1;
        if (Buffer.byteLength(line) > MAX_LINE_BYTES || this.rows > AUDIT_MAX_ROWS || !uuid(root) || !uuid(id) || this.ids.has(id)) {
          this.blocked = true;
          break;
        }
        if (!this.roots.has(root)) {
          this.rootCount += 1;
          this.roots.set(root, 0);
        }
        this.roots.set(root, this.roots.get(root)! + 1);
        this.ids.set(id, root);
        if (this.rootCount > AUDIT_MAX_ROOTS || this.roots.get(root)! > AUDIT_MAX_PER_ROOT) {
          this.blocked = true;
          break;
        }
      }
      return;
    }
    // A corrupt or future header is not permission to overwrite evidence.
    if (header !== undefined && (prior === null || prior >= day - 6)) {
      this.blocked = true;
      return;
    }
    try {
      writeFileSync(file, "", { mode: 0o600 });
    } catch {
      this.blocked = true;
      return;
    }
    try {
      chmodSync(file, 0o600);
    } catch {
      this.blocked = true;
      return;
    }
    try {
      appendFileSync(file, `{"audit_day":${day}}\n`);
    } catch {
      this.blocked = true;
    }
  }

  record(e: AuditRecord): boolean {
    if (!this.enabled) return false;
    if (e.safe !== true) {
      this.log("[ai-mmo] community_audit outcome=excluded_context");
      return false;
    }
    const now = this.seconds();
    const day = Math.floor(now / 86400);
    if (
      typeof e.at !== "number" || Math.abs(now - e.at) > 30 || !uuid(e.delivery_id) || !uuid(e.root_id) ||
      (e.parent_id !== "" && !uuid(e.parent_id)) || typeof e.actor !== "number" || !Number.isInteger(e.actor) ||
      e.actor <= 0 || e.actor > 4294967295 || typeof e.depth !== "number" || !Number.isInteger(e.depth) ||
      e.depth < 0 || e.depth > 2 || typeof e.text !== "string" || Buffer.byteLength(e.text) > 500 ||
      typeof e.scope !== "string" || e.scope.length > 96 || !/^[\d:]+$/.test(e.scope)
    ) {
      return false;
    }
    if (this.day !== day) this.reset(day);
    if (this.blocked) {
      this.log("[ai-mmo] community_audit outcome=storage_blocked");
      return false;
    }
    if (this.ids.has(e.delivery_id)) return false;
    if ((e.depth === 0 && (e.parent_id !== "" || e.root_id !== e.delivery_id)) ||
        (e.depth > 0 && this.ids.get(e.parent_id) !== e.root_id)) {
      this.log("[ai-mmo] community_audit outcome=missing_parent");
      return false;
    }
    if (this.rows >= AUDIT_MAX_ROWS || (this.roots.get(e.root_id) ?? 0) >= AUDIT_MAX_PER_ROOT ||
        (!this.roots.has(e.root_id) && this.rootCount >= AUDIT_MAX_ROOTS)) {
      this.log("[ai-mmo] community_audit outcome=sample_cap");
      return false;
    }
    const line = JSON.stringify({
      delivery_id: e.delivery_id, root_id: e.root_id, parent_id: e.parent_id, actor: e.actor, depth: e.depth,
      scope: e.scope, text: e.text, at: e.at, safe: e.safe, offer: e.offer,
    });
    try {
      appendFileSync(this.path(day), `${line}\n`);
    } catch {
      this.blocked = true;
      this.log("[ai-mmo] community_audit outcome=write_failed");
      return false;
    }
    if (!this.roots.has(e.root_id)) {
      this.rootCount += 1;
      this.roots.set(e.root_id, 0);
    }
    this.roots.set(e.root_id, this.roots.get(e.root_id)! + 1);
    this.ids.set(e.delivery_id, e.root_id);
    this.rows += 1;
    this.log("[ai-mmo] community_audit outcome=captured");
    return true;
  }

  /** Remove slots whose day is more than six days old. */
  purge(): void {
    if (this.dir === "") return;
    const day = Math.floor(this.seconds() / 86400);
    for (let slot = 0; slot <= 6; slot++) {
      const name = join(this.dir, `ai-mmo-community-chat-${slot}.jsonl`);
      let header: string | undefined;
      try {
        header = readFileSync(name, "utf8").split("\n", 1)[0];
      } catch {
        continue;
      }
      const prior = headerDay(header);
      if (prior !== null && prior < day - 6) rmSync(name, { force: true });
    }
  }
}

let shared: CommunityAudit | null = null;
let purgeTimer: ReturnType<typeof setInterval> | null = null;

/**
 * The process audit (lazily created from AI_MMO_COMMUNITY_AUDIT_DIR). When enabled
 * it purges once on creation and every five minutes, as the Lua script did at load.
 */
export function communityAudit(): CommunityAudit {
  if (!shared) {
    shared = new CommunityAudit({ dir: process.env.AI_MMO_COMMUNITY_AUDIT_DIR });
    if (shared.enabled) {
      const audit = shared;
      audit.purge();
      purgeTimer = setInterval(() => audit.purge(), PURGE_EVERY_MS);
      purgeTimer.unref?.();
    }
  }
  return shared;
}

/** Tests: replace (or with null, reset) the process audit. */
export function setCommunityAuditForTests(audit: CommunityAudit | null): void {
  if (purgeTimer) clearInterval(purgeTimer);
  purgeTimer = null;
  shared = audit;
}
