import { expect, test } from "bun:test";
import { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import { zodResponseFormat } from "openai/helpers/zod";
import { z } from "zod";
import type { completeStructured } from "./llm.ts";

const choiceSchema = z.object({
  choice: z.enum(["quest", "decline"]),
  target: z.number().int().positive().nullable(),
}).strict();

// Type-only call contract: this function is never invoked and cannot call a provider.
function inferredStructuredCall(complete: typeof completeStructured) {
  return complete({ model: "fixture", system: "fixture", user: "fixture",
    schema: choiceSchema, schemaName: "validation_boundary" });
}

test("shared structured wrapper infers schema output without a cast", () => {
  type Decision = Awaited<ReturnType<typeof inferredStructuredCall>>["parsed"];
  const parsed: Decision = { choice: "quest", target: 7 };
  const choice: "quest" | "decline" = parsed.choice;
  expect(choice).toBe("quest");
  // @ts-expect-error the inferred schema excludes unoffered choices
  const invalid: Decision = { choice: "forced", target: 7 };
  expect(choiceSchema.safeParse(invalid).success).toBe(false);
});

test("OpenAI structured outputs preserve Zod 4 schema and response validation", () => {
  const format = zodResponseFormat(choiceSchema, "validation_boundary");
  expect(format.type).toBe("json_schema");
  expect(format.json_schema).toMatchObject({
    name: "validation_boundary", strict: true,
    schema: {
      type: "object", additionalProperties: false, required: ["choice", "target"],
      properties: { choice: { type: "string", enum: ["quest", "decline"] } },
    },
  });
  const parsed = format.$parseRaw('{"choice":"quest","target":7}');
  const choice: "quest" | "decline" = parsed.choice;
  expect(choice).toBe("quest");
  expect(parsed.target).toBe(7);
  expect(format.$parseRaw('{"choice":"decline","target":null}')).toEqual({ choice: "decline", target: null });
  for (const raw of [
    '{"choice":"quest"}',
    '{"choice":"forced","target":7}',
    '{"choice":"quest","target":"7"}',
    '{"choice":"quest","target":-1}',
    '{"choice":"quest","target":7,"extra":true}',
  ]) expect(() => format.$parseRaw(raw)).toThrow();
});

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
