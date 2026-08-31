export function optionValue(args: string[], name: string): string | undefined {
  const index = args.indexOf(name);
  if (index < 0) return undefined;
  const value = args[index + 1];
  if (!value || value.startsWith("--")) throw new Error(`${name} requires a value`);
  return value;
}

export function parseSoakHours(args: string[]): number {
  const raw = optionValue(args, "--hours") ?? "24";
  const hours = Number(raw);
  if (!Number.isFinite(hours) || hours <= 0 || hours > 24) {
    throw new Error("--hours must be a finite number greater than 0 and at most 24");
  }
  return hours;
}

export function parsePopulationSeed(args: string[], fallback: string): string {
  const seed = optionValue(args, "--seed") ?? fallback;
  if (!seed) throw new Error("--seed requires a value");
  return seed;
}
