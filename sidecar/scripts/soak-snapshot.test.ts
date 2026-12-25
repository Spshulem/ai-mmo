import { expect, test } from "bun:test";
import { soakOnlineBodies } from "./soak-snapshot.ts";

test("soak counts the full realm independently of the Inspector preview", () => {
  expect(soakOnlineBodies({ population: { online_bodies: 3000 },
    souls: Array.from({ length: 200 }, () => ({ online: true })) })).toBe(3000);
  expect(soakOnlineBodies({ population: { online_bodies: 0 } })).toBe(0);
});

test("missing or malformed aggregate cannot silently become zero or preview count", () => {
  for (const value of [undefined, null, "3000", -1, 1.5, NaN, Infinity]) {
    expect(() => soakOnlineBodies({ population: { online_bodies: value }, souls: [{ online: true }] })).toThrow();
  }
  expect(() => soakOnlineBodies(null)).toThrow();
  expect(() => soakOnlineBodies({})).toThrow();
});
