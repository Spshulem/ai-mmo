# Coherent player souls

2026-09-13: [Soul decision authority](decision-authority/spec.md) now controls
who chooses goals and commitments across this runtime. The original duel slice
below is historical foundation; its fixed choice/reply handlers do not satisfy
the new requirement for model-owned decisions.

## User scenarios and evidence

E1: A player requests a duel in party and whisper; the soul verbally accepts but starts an unrelated recruitment conversation. E2: The player corrects the meeting place to "here"; the soul repeats its own invented location as an agreement. E3: OpenAGI's thesis requires directional adaptive scrutiny, short/medium/long memory and specialization through division. These are user-provided observations and design direction, not BuildBetter customer data.

P1: A nearby player says "duel me here". The soul either requests a real consent-based duel at the current location or gives a truthful limitation. It must never claim movement or a completed duel without observation. Repeated requests while pending do not produce duplicate challenges. [E1,E2]

P1: A soul recognizes corrections and unfinished obligations across eligible channels. Private transcript content stays private; internal commitment state is shared without disclosing it to public chat. Native facts outrank player claims; player corrections outrank the soul's invented dialogue. [E1,E2]

P2: Across sessions the soul remembers observed outcomes and relationship history. Repeated experiences can become scoped principles; corrections invalidate superseded beliefs. Hypotheses and generated speech never become observed facts merely through repetition. [E2,E3]

P2: Souls develop useful specializations with bounded permissions, resource budgets and measured outcomes. A specialist must reduce repeated work or improve outcomes, not simply increase agent count. [E3]

## Functional requirements

- FR1: Maintain one coherent attention/commitment owner per soul across dialogue and native actions. Capture actor generation, current location, availability and observation age.
- FR2: Separate short-lived working context, durable episodes/commitments, and evidence-backed principles. Every memory carries source, audience, time, confidence and supersession links.
- FR3: Scrutiny chooses act/ask/watch/ignore/specialize using capability, uncertainty, urgency, competing obligations and soul preferences. Evaluate outcomes separately from intention.
- FR4: Native execution requires fresh actor validation and a durable no-replay claim. Native request, start, completion, interruption and indeterminate result are different states. Timeout is never success.
- FR5: Explicit corrections override stale generated assertions. Unsupported actions receive a truthful answer rather than fictional cooperation.
- FR6: Pause conflicting ambient speech during a directed interaction, including generated responses already in flight. Do not reveal private reasons publicly.
- FR7: Provide an authenticated soul inspector showing observations, memory provenance, active obligations, decisions, action receipts and outcome history. No hidden reasoning transcript is required.
- FR8: Share a bounded runtime across thousands of soul identities, not one always-on model process per soul. Preserve the deployed 300-soul cohort and $10 UTC-day cap until separately authorized to scale. Deterministic combat stays native.

## Success criteria

- In 100 correction/repetition/channel-switch/disconnect/restart tests: zero duplicate dispatched actions, false completion receipts, private-to-public leaks or invented location assertions in the guarded duel flow.
- A live consenting-human duel and a separately authorized autonomous-bot trial show request, start, native end and subsequent recall before marking gameplay complete.
- In 20 cross-session interactions, explicit corrections remain effective and recalled outcomes match receipts.
- In 1,000-identity load replay, no cross-soul memory leakage, unbounded queued work or budget overspend. Report latency distributions rather than assumed capacity.
- Specialization must beat the generalist baseline on a held-out task set without exceeding its tool or budget limits.

## Key entities

Soul; scoped observation; belief; correction; commitment; action receipt; memory episode; principle; specialist; outcome assessment.

## Assumptions and exclusions

The native body is preserved. There is no promise that failures can literally never happen; failures must be detected and represented honestly. No personality rewrite, world reset, synthetic AH stock, autonomous currency grant, new model choice or mass population change is included. This work extends the existing living-world feature/PR. BuildBetter context is unrelated and was not queried.

## Initial release boundary

The first integrated slice covers explicit duel requests, a durable action claim, native request/start/end evidence, cross-channel attention suppression and truthful fallback. It does not certify universal natural-language planning, full three-tier consolidation, adaptive scrutiny, specialist propagation, economics or all cooperation workflows. Those remain separately gated milestones in tasks.md.
