export {};

const baseUrl = process.env.AI_MMO_INSPECTOR_URL ?? "http://127.0.0.1:8787";
const token = process.env.SIDECAR_INTERNAL_TOKEN;
if (!token) throw new Error("SIDECAR_INTERNAL_TOKEN is required");
const hoursArg = process.argv.indexOf("--hours");
const requestedHours = hoursArg >= 0 ? Number(process.argv[hoursArg + 1]) : 24;
const durationMs = Math.max(1 / 60, Math.min(24, requestedHours)) * 60 * 60 * 1000;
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
  const snapshot = await inspector.json() as { counts?: Record<string, number>; souls?: Array<{ online?: boolean }> };
  samples.push({ at: new Date().toISOString(), status, online: snapshot.souls?.filter((s) => s.online).length ?? 0, counts: snapshot.counts ?? {} });
  if (Date.now() - startedAt < durationMs) await Bun.sleep(intervalMs);
} while (Date.now() - startedAt < durationMs);

const output = {
  started_at: new Date(startedAt).toISOString(), finished_at: new Date().toISOString(),
  requested_hours: requestedHours, sample_count: samples.length,
  first: samples[0], last: samples.at(-1),
  acceptance: {
    continuous_probe_success: true,
    note: "This proves sidecar/API continuity only; client-visible chat and dungeon gates still require in-game evidence.",
  },
};
console.log(JSON.stringify(output, null, 2));
