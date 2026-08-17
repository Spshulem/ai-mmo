export interface Clock {
  now(): number;
}

export interface RandomSource {
  next(): number;
  readonly state: number;
}

export class ManualClock implements Clock {
  constructor(private currentMs = 0) {}

  now(): number {
    return this.currentMs;
  }

  set(valueMs: number): void {
    if (!Number.isSafeInteger(valueMs) || valueMs < this.currentMs) {
      throw new Error("manual clock cannot move backwards");
    }
    this.currentMs = valueMs;
  }

  advance(deltaMs: number): number {
    if (!Number.isSafeInteger(deltaMs) || deltaMs < 0) {
      throw new Error("clock advance must be a non-negative safe integer");
    }
    this.currentMs += deltaMs;
    return this.currentMs;
  }
}

export const systemClock: Clock = Object.freeze({
  now: () => Date.now(),
});

// Xorshift32 is compact, deterministic across JS runtimes, and its complete
// state fits in the persisted simulation snapshot. It is not cryptographic.
export class SeededRng implements RandomSource {
  private current: number;

  constructor(seed: number) {
    if (!Number.isSafeInteger(seed)) throw new Error("RNG seed must be a safe integer");
    this.current = (seed >>> 0) || 0x6d2b79f5;
  }

  get state(): number {
    return this.current >>> 0;
  }

  nextUint32(): number {
    let value = this.current >>> 0;
    value ^= value << 13;
    value ^= value >>> 17;
    value ^= value << 5;
    this.current = value >>> 0;
    return this.current;
  }

  next(): number {
    return this.nextUint32() / 0x1_0000_0000;
  }

  integer(minInclusive: number, maxInclusive: number): number {
    if (!Number.isInteger(minInclusive) || !Number.isInteger(maxInclusive) || maxInclusive < minInclusive) {
      throw new Error("invalid deterministic integer range");
    }
    return minInclusive + Math.floor(this.next() * (maxInclusive - minInclusive + 1));
  }
}

export interface IdFactory {
  next(): string;
}

export class DeterministicIdFactory implements IdFactory {
  private index = 0;

  constructor(private readonly prefix = "00000000-0000-4000-8000") {}

  next(): string {
    this.index += 1;
    return `${this.prefix}-${this.index.toString(16).padStart(12, "0")}`;
  }
}

export const randomIdFactory: IdFactory = Object.freeze({
  next: () => crypto.randomUUID(),
});

export function cloneDeterministic<T>(value: T): T {
  return structuredClone(value);
}
