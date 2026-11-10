// Port of lua/tests/community_audit_test.lua (08_community_audit.lua).

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AUDIT_GATE_FILE, CommunityAudit, communityAudit, setCommunityAuditForTests, type AuditRecord } from "./community-audit.ts";

let dir: string;
let nowS: number;
const quiet = () => undefined;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "community-audit-"));
  writeFileSync(join(dir, AUDIT_GATE_FILE), "");
  nowS = 20000 * 86400 + 100;
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
  setCommunityAuditForTests(null);
});

const load = () => new CommunityAudit({ dir, now: () => nowS * 1000, log: quiet });
const id = (n: number) => `00000000-0000-4000-8000-${n.toString().padStart(12, "0")}`;
function event(n: number, root?: number, parent?: number, depth = 0): AuditRecord {
  return {
    delivery_id: id(n), root_id: id(root ?? n), parent_id: parent ? id(parent) : "", actor: 1, depth,
    text: "fixture", scope: "0:0:0:1:12", at: nowS, safe: true, offer: false,
  };
}
const slots = () => readdirSync(dir).filter((f) => f.startsWith("ai-mmo-community-chat-"));

describe("community audit (08_community_audit.lua)", () => {
  test("privacy, restart dedup, linked turns, bounded capture and retention", () => {
    let A = load();
    const unsafe = { ...event(1), safe: false };
    expect(A.record(unsafe)).toBe(false);
    expect(slots()).toHaveLength(0); // no human-tainted text, no file creation

    expect(A.record(event(1))).toBe(true);
    expect(A.record(event(1))).toBe(false); // duplicate native delivery ignored
    expect(A.record(event(2, 1, 1, 1))).toBe(true);
    expect(A.record(event(3, 1, 2, 2))).toBe(true);
    expect(A.record(event(4, 1, 99, 1))).toBe(false); // unknown parent
    expect(A.record(event(5, 6, 1, 1))).toBe(false); // cross-root parent

    const file = join(dir, `ai-mmo-community-chat-${20000 % 7}.jsonl`);
    expect((statSync(file).mode & 0o777).toString(8)).toBe("600");
    const lines = readFileSync(file, "utf8").split("\n");
    expect(lines[0]).toBe('{"audit_day":20000}');
    expect(JSON.parse(lines[1]!)).toEqual(event(1));
    expect(lines).toHaveLength(5); // header, three rows, trailing newline

    A = load();
    expect(A.rows).toBe(0);
    expect(A.record(event(1))).toBe(false);
    expect(A.rows).toBe(3); // restart restores dedup and caps

    for (let n = 10; n <= 508; n++) expect(A.record(event(n))).toBe(true);
    expect(A.rootCount).toBe(500);
    expect(A.record(event(509))).toBe(false); // root sampling cap

    nowS += 86400;
    expect(A.record({ ...event(600), at: nowS })).toBe(true);
    expect(A.rootCount).toBe(1); // the UTC day rotates budgets

    rmSync(dir, { recursive: true, force: true });
    expect(A.record({ ...event(601), at: nowS })).toBe(false);
    expect(A.blocked).toBe(true);
    mkdirSync(dir);
    expect(A.record({ ...event(602), at: nowS })).toBe(false); // uncertain storage stays blocked

    writeFileSync(join(dir, `ai-mmo-community-chat-${20001 % 7}.jsonl`), '{"audit_day":20001}\n');
    writeFileSync(join(dir, `ai-mmo-community-chat-${20000 % 7}.jsonl`), '{"audit_day":20000}\n');
    nowS += 7 * 86400;
    A.purge();
    expect(slots()).toHaveLength(0); // expired text is purged from fixed slots
  });

  test("per-root cap, field validation, stale clocks and protected headers", () => {
    const A = load();
    expect(A.record(event(1))).toBe(true);
    let parent = 1;
    for (let n = 2; n <= 8; n++) {
      expect(A.record(event(n, 1, parent, 1))).toBe(true);
      parent = n;
    }
    expect(A.record(event(9, 1, 1, 1))).toBe(false); // eight lines per root

    expect(A.record({ ...event(20), at: nowS - 31 })).toBe(false);
    expect(A.record({ ...event(21), scope: "team:0" })).toBe(false);
    expect(A.record({ ...event(22), depth: 3 })).toBe(false);
    expect(A.record({ ...event(23), actor: 0 })).toBe(false);
    expect(A.record({ ...event(24), text: "x".repeat(501) })).toBe(false);
    expect(A.record({ ...event(25), delivery_id: "not-a-uuid" })).toBe(false);
    expect(A.record({ ...event(26), parent_id: id(1) })).toBe(false); // a root has no parent

    // A corrupt or future header in today's slot is never overwritten.
    nowS += 86400;
    const slot = join(dir, `ai-mmo-community-chat-${20001 % 7}.jsonl`);
    writeFileSync(slot, "garbage\n");
    const B = load();
    expect(B.record({ ...event(30), at: nowS })).toBe(false);
    expect(B.blocked).toBe(true);
    expect(readFileSync(slot, "utf8")).toBe("garbage\n");

    // An old header in the slot (a week ago) is replaced.
    writeFileSync(slot, '{"audit_day":19994}\n{"delivery_id":"x"}\n');
    const C = load();
    expect(C.record({ ...event(31), at: nowS })).toBe(true);
    expect(readFileSync(slot, "utf8").split("\n")[0]).toBe('{"audit_day":20001}');
  });

  test("disabled without the gate file or the directory", () => {
    rmSync(join(dir, AUDIT_GATE_FILE));
    expect(load().enabled).toBe(false);
    expect(load().record(event(1))).toBe(false);
    expect(slots()).toHaveLength(0);
    expect(new CommunityAudit({ dir: undefined }).enabled).toBe(false);

    const saved = process.env.AI_MMO_COMMUNITY_AUDIT_DIR;
    delete process.env.AI_MMO_COMMUNITY_AUDIT_DIR;
    setCommunityAuditForTests(null);
    expect(communityAudit().enabled).toBe(false);
    if (saved !== undefined) process.env.AI_MMO_COMMUNITY_AUDIT_DIR = saved;
    expect(existsSync(dir)).toBe(true);
  });
});
