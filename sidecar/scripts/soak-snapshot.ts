/** The Inspector soul list is a preview; only its aggregate covers all bodies. */
export function soakOnlineBodies(snapshot: unknown): number {
  const value = (snapshot as { population?: { online_bodies?: unknown } } | null)?.population?.online_bodies;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new Error("Soak population aggregate unavailable or invalid");
  }
  return value;
}
