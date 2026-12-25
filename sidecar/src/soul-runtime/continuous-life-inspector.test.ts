import { expect, test } from "bun:test";
import { safeLifeDecision } from "./continuous-life-inspector.ts";

test("continuous-life Inspector projection omits private prose and hidden rationale", () => {
  const projection = safeLifeDecision({
    disposition: "commit",
    motivation: { change: "revise", state: { summary: "private" } },
    relationships: [{ counterpart_soul_id: 2 }],
    activity: { adapter: "quest", purpose: "Help a friend finish the mine quest", review_after_ms: 60_000, expires_after_ms: 900_000, scope: { secret: "target" } },
    attention: { routine_event_kinds: ["combat.tick"] },
    speech: { audience: "private", text: "a private whisper" },
    rationale: "hidden model rationale",
  });
  expect(projection.activity?.adapter).toBe("quest");
  expect(projection.relationship_revisions).toBe(1);
  expect(projection.speech_requested).toBe(true);
  expect(JSON.stringify(projection)).not.toContain("private whisper");
  expect(JSON.stringify(projection)).not.toContain("hidden model rationale");
  expect(JSON.stringify(projection)).not.toContain("secret");
});
