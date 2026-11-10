import { describe, expect, test } from "bun:test";
import { ACORE_DIALECT, FOREVER_DIALECT } from "./core-dialect.ts";
import { canonicalizePlayerbotLookupName } from "./playerbot-name.ts";
import { nativePersona, starterProgram } from "./living-world/native-cohort.ts";

describe("era dialect", () => {
  test("Classic tables drop TBC/WotLK content and cap at 60/51", () => {
    expect(FOREVER_DIALECT.maxLevel).toBe(60);
    expect(FOREVER_DIALECT.talentCap).toBe(51);
    expect(ACORE_DIALECT.talentCap).toBe(71);
    expect(FOREVER_DIALECT.professionSkillIds).not.toContain(755);
    expect(FOREVER_DIALECT.craftingSkillIds).not.toContain(773);
    expect(ACORE_DIALECT.craftingSkillIds).toEqual([164, 165, 171, 197, 202, 755, 773]);
    expect(FOREVER_DIALECT.classNames[6]).toBeUndefined();
    expect(FOREVER_DIALECT.raceNames[10]).toBeUndefined();
    expect(FOREVER_DIALECT.gameName).toBe("World of Warcraft Classic");
    expect(ACORE_DIALECT.gameName).toBe("World of Warcraft: Wrath of the Lich King");
    expect(FOREVER_DIALECT.inventory).toMatchObject({ bagSlotStart: 30, bagSlotEnd: 35, backpackStart: 35, backpackEnd: 63 });
  });

  test("Forever name lookup trims blanks and keeps the first word like TrinityCore", () => {
    expect(canonicalizePlayerbotLookupName(" thORA ironforge ", "forever")).toBe("Thora");
    expect(canonicalizePlayerbotLookupName("thORA", "acore")).toBe("Thora");
    expect(canonicalizePlayerbotLookupName("thora x", "acore")).toBe("Thora x");
  });

  test("native cohort binds Skyborne and cross-faction bodies and caps objectives at 60", () => {
    expect(nativePersona({}, { name: "Aeris", race: 96, class: 7, gender: 1 }, FOREVER_DIALECT)).toMatchObject({ race: "Skyborne", class: "shaman" });
    expect(nativePersona({}, { name: "Brom", race: 3, class: 7, gender: 0 }, FOREVER_DIALECT)).toMatchObject({ race: "Dwarf", class: "shaman" });
    expect(() => nativePersona({}, { name: "Dk", race: 1, class: 6, gender: 0 }, FOREVER_DIALECT)).toThrow();
    expect(() => nativePersona({}, { name: "Vel", race: 96, class: 1, gender: 0 }, ACORE_DIALECT)).toThrow();
    expect(starterProgram(58, 50, FOREVER_DIALECT).objective).toMatchObject({ kind: "level_up", target_amount: 60 });
    expect(starterProgram(60, 50, FOREVER_DIALECT).objective.kind).toBe("explore");
    expect(() => starterProgram(61, 50, FOREVER_DIALECT)).toThrow();
    expect(starterProgram(60, 50, ACORE_DIALECT).objective).toMatchObject({ kind: "level_up", target_amount: 65 });
  });
});
