import { describe, expect, test } from "bun:test";

const appSource = Bun.file(new URL("./inspector/app.js", import.meta.url));

describe("Soul Inspector UI contracts", () => {
  test("clears private dashboard state after a refresh failure", async () => {
    const source = await appSource.text();
    expect(source).toContain("snapshot=null;renderEmpty();setStatus(false");
    expect(source).toContain('function renderEmpty(){for(const id of ["kpis"');
  });

  test("defaults comparison to distinct souls and preserves strategy intent", async () => {
    const source = await appSource.text();
    expect(source).toContain('id==="right-soul"&&snapshot.souls.length>1');
    expect(source).toContain('(strategies.enable||[]).map(v=>`+${v}`)');
    expect(source).toContain('(strategies.disable||[]).map(v=>`-${v}`)');
    expect(source).toContain('function renderPopulationMix()');
    expect(source).toContain('snapshot.population?.profiles');
    expect(source).toContain('population.online_bodies');
    expect(source).toContain('Object.entries(soul.persona||{})');
  });
  test("shows native commitment evidence without conflating credit and contribution",async()=>{
    const source=await appSource.text();
    expect(source).toContain('/inspector/api/commitments?hours=');
    expect(source).toContain('function renderCommitments()');
    expect(source).toContain('Overdue · reconciliation required');
    expect(source).toContain('contribution not certified');
    expect(source).toContain('Commitment evidence unavailable—not zero activity.');
    expect(source).toContain('loadId!==loadSequence');
    expect(source).not.toContain('innerHTML');
  });
});
