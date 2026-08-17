import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { addonSnapshotPayload } from "../routes/rts-adapter.ts";
import { makeSimulationFixture } from "./fixtures.ts";

describe("tracked AIRTSHud protocol contract", () => {
  test("keeps UUID idempotency, chunking, sequencing, resync, and compatibility handling", () => {
    const root = resolve(import.meta.dir, "../../../addons/AIRTSHud");
    const protocol = readFileSync(resolve(root, "Protocol.lua"), "utf8");
    const commands = readFileSync(resolve(root, "Commands.lua"), "utf8");
    expect(protocol).toContain("CHUNK_PAYLOAD_BYTES");
    expect(protocol).toContain("MAX_REORDER_BUFFER");
    expect(protocol).toContain("RequestResync");
    expect(protocol).toContain("protocol_mismatch");
    expect(commands).toMatch(/%08x-%04x-4%03x-%x%03x-%04x%08x/);
    expect(commands).toContain("expected_version");
    expect(commands).toContain("entity_ids");
  });

  test("pins the Lua transport regression to the real 1356-byte initial solo snapshot", () => {
    const root = resolve(import.meta.dir, "../../../addons/AIRTSHud");
    const fixture = makeSimulationFixture({ solo: true });
    const generated = addonSnapshotPayload(fixture.state, fixture.actorA, fixture.clock.now());
    const frozen = readFileSync(resolve(root, "tests/initial-solo-snapshot.txt"), "utf8").trimEnd();
    expect(Buffer.byteLength(generated, "utf8")).toBe(1_356);
    expect(frozen).toBe(generated);

    const bridge = readFileSync(resolve(root, "../../lua/scripts/rts_bridge.lua"), "utf8");
    const serverRegression = readFileSync(resolve(root, "tests/server_transport_test.lua"), "utf8");
    expect(bridge).toContain("MAX_MESSAGE_BYTES = 240");
    expect(bridge).toContain("MAX_CHUNKS = 128");
    expect(bridge).toContain("plan_chunks");
    expect(bridge).toContain('lower == "units" or lower == "buildings"');
    expect(bridge).toContain("bounded_entity_summary");
    expect(serverRegression).toContain("#delivery.message <= 240");
    expect(serverRegression).toContain("reconstructed == snapshot");
  });
});
