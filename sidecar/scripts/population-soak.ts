export {};

import { parseSoakHours } from "./cli.ts";
import { soakOnlineBodies } from "./soak-snapshot.ts";

const baseUrl = process.env.AI_MMO_INSPECTOR_URL ?? "http://127.0.0.1:8787";
const token = process.env.SIDECAR_INTERNAL_TOKEN;
if (!token) throw new Error("SIDECAR_INTERNAL_TOKEN is required");
const requestedHours = parseSoakHours(process.argv.slice(2));
const durationMs = requestedHours * 60 * 60 * 1000;
const intervalMs = Math.min(60_000, Math.max(5_000, durationMs / 120));
const startedAt = Date.now();
const samples: Array<Record<string, unknown>> = [];

do {
  const [health, population, inspector] = await Promise.all([
    fetch(`${baseUrl}/healthz`, { headers: { Authorization: `Bearer ${token}` } }),
    fetch(`${baseUrl}/population/status`, { headers: { Authorization: `Bearer ${token}` } }),
    fetch(`${baseUrl}/inspector/api/snapshot?hours=24&limit=50`, { headers: { Authorization: `Bearer ${token}` } }),
  ]);
  if (!health.ok || !population.ok || !inspector.ok) {
    throw new Error(`probe failed health=${health.status} population=${population.status} inspector=${inspector.status}`);
  }
  const status = await population.json() as Record<string, unknown>;
  const snapshot = await inspector.json() as { counts?: Record<string, number> };
  samples.push({ at: new Date().toISOString(), status, online: soakOnlineBodies(snapshot), counts: snapshot.counts ?? {} });
  if (Date.now() - startedAt < durationMs) await Bun.sleep(intervalMs);
} while (Date.now() - startedAt < durationMs);

const output = {
  started_at: new Date(startedAt).toISOString(), finished_at: new Date().toISOString(),
  requested_hours: requestedHours, sample_count: samples.length,
  first: samples[0], last: samples.at(-1),
  acceptance: {
    continuous_probe_success: true,
    note: "This records successful API probes and full population totals at sample times; gaps between probes, native uptime, client-visible chat and dungeon completion require separate evidence.",
  },
};
console.log(JSON.stringify(output, null, 2));
