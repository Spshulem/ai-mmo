type Gate = "allowed" | "blocked" | "unknown";
/** Cached scheduler state is diagnostic evidence, never execution authority. */
export function parseNativeActivity(text: string) {
  const invalid = {available: false as const, reason: "invalid"};
  if (text.length > 1024) return invalid;
  const fields = new Map<string, string>();
  for (const token of text.trim().split(/\s+/)) {
    const parts = token.split("=");
    if (parts.length !== 2 || fields.has(parts[0]!)) return invalid;
    fields.set(parts[0]!, parts[1]!);
  }
  if (fields.size !== 12 || fields.get("travel_index") !== "3"
    || fields.get("detailed_move_index") !== "6" || fields.get("party_index") !== "7") return invalid;
  const gates: Gate[] = [];
  for (let index = 0; index < 9; index++) {
    const value = fields.get(`gate_${index}`);
    if (value !== "allowed" && value !== "blocked" && value !== "unknown") return invalid;
    gates.push(value);
  }
  return {available: true as const, source: "native_cached_activity" as const,
    general: gates[8]!, party: gates[7]!, travel: gates[3]!, detailed_move: gates[6]!,
    freshness: "unknown" as const, command_authorized: false as const,
    completion_certified: false as const};
}
