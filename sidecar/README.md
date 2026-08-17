# sidecar

HTTP service that bridges Eluna scripts to GPT-5.6 Luna. See
[`../docs/AI_NPC_DESIGN.md`](../docs/AI_NPC_DESIGN.md) for design.

## Stack

- **Bun** runtime + **Hono** server
- **OpenAI SDK v5** with `zodResponseFormat` for structured outputs
- **Zod** schemas for request validation and DM response shape
- In-memory TTL cache for chatter (60s)
- Loads `OPENAI_API_KEY` from project-root `.env`

## Endpoints

| Route | Body schema | Model | Notes |
|---|---|---|---|
| `GET /healthz` | — | — | Liveness |
| `POST /npc/say` | `NpcSayRequest` | `gpt-5.6-luna` | Cached chatter |
| `POST /npc/dm` | `DmRequest` | `gpt-5.6-luna` | Structured output, allowlist-validated |

Schemas live in `src/types.ts`.

## Run

```bash
cd sidecar
bun install
bun run dev          # hot-reload, listens on :8787
```

## Smoke test

In one terminal: `bun run dev`

In another:

```bash
bun run smoke
```

You should see plain-text and structured-output calls round-trip with
`gpt-5.6-luna`; record actual latency because medium reasoning can vary by
prompt complexity.

## Env

Read from `../.env` (project root). Required:

```
OPENAI_API_KEY=
SIDECAR_INTERNAL_TOKEN=
OPENAI_MODEL_CHATTER=gpt-5.6-luna
OPENAI_MODEL_DM=gpt-5.6-luna
OPENAI_REASONING_EFFORT=medium
SIDECAR_PORT=8787
```

## Layout

```
sidecar/
├── package.json
├── tsconfig.json
├── src/
│   ├── env.ts          # loads ../.env, validates required vars
│   ├── types.ts        # Zod schemas for requests + DM response
│   ├── cache.ts        # TTL map
│   ├── llm.ts          # OpenAI client + complete() / completeStructured()
│   ├── index.ts        # Hono app entrypoint
│   └── routes/
│       ├── health.ts
│       ├── npc-say.ts  # cached chatter
│       └── npc-dm.ts   # structured DM with allowlist validation
└── scripts/
    └── smoke.ts        # end-to-end sanity check
```

## Defense-in-depth

Even though `/npc/dm` uses `response_format: { type: "json_schema" }` to constrain the model, the route also re-validates `spawn_adds` against the request's `allowed_adds` and clamps `phase_transition` to `[1, max_phases]`. Belt-and-suspenders against schema drift or jailbreaks.
