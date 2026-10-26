import { expect, test } from "bun:test";
import { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import { z } from "zod";

test("oversized constrained collections reject before allocating per-item issues", () => {
  let visited = 0;
  const item = z.preprocess(value => { visited++; return value; }, z.number());
  const parsed = z.array(item).max(4).safeParse(Array(10_000).fill("invalid"));
  expect(parsed.success).toBe(false);
  expect(visited).toBe(0);
  if (!parsed.success) {
    expect(parsed.error.issues).toHaveLength(1);
    expect(parsed.error.issues[0]?.code).toBe("too_big");
  }
});

test("patched validator keeps strict request rejection and typed payload values", async () => {
  const schema = z.object({ payload: z.record(z.string(), z.unknown()),
    targets: z.array(z.number().int().positive()).max(4) }).strict();
  const app = new Hono().post("/fixture", zValidator("json", schema), c => c.json(c.req.valid("json")));
  const send = (body: unknown) => app.request("/fixture", { method: "POST",
    headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const accepted = await send({ payload: { count: 2, detail: null }, targets: [1, 2] });
  expect(accepted.status).toBe(200);
  expect(await accepted.json()).toEqual({ payload: { count: 2, detail: null }, targets: [1, 2] });
  for (const body of [
    { payload: {}, targets: [1], unexpected: true },
    { payload: {}, targets: [1, 2, 3, 4, 5] },
    { payload: {}, targets: ["1"] },
  ]) expect((await send(body)).status).toBe(400);
});
