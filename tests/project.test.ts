import { describe, expect, it } from "vitest";
import { resolveParams } from "../src/params.js";
import { validateProject } from "../src/validateProject.js";
import { APP, config, library, sample } from "./helpers.js";

const messages = (p: ReturnType<typeof sample>, app = APP) => validateProject(p, library, config, app).map((i) => i.message);

describe("sample projects", () => {
  it.each(["tackup-swing-arms", "tackup-missing-interlock", "tackup-deadlock", "clamp-slide"])("%s is valid", (name) => {
    expect(validateProject(sample(name), library, config, APP)).toEqual([]);
  });
});

describe("project checks", () => {
  it("refuses a file saved by a newer minor version, opens a newer revision with a warning", () => {
    const p = sample("tackup-swing-arms");
    p.savedWith = "00.16.00";
    expect(messages(p)[0]).toContain("Install v00.16.00 or later");
    p.savedWith = "00.15.05";
    const issues = validateProject(p, library, config, APP);
    expect(issues.map((i) => i.severity)).toEqual(["warning"]);
  });

  it("keeps but reports a block type that is not installed", () => {
    const p = sample("tackup-swing-arms");
    p.blocks[2]!.type = "robot_arm@3";
    expect(messages(p)).toContain("block type robot_arm@3 is not installed; it is kept in the file but cannot be simulated");
  });

  it("checks states, positions, steps and moments used in conditions", () => {
    const p = sample("tackup-swing-arms");
    const arms = p.steps.find((s) => s.id === "arms_in")!;
    arms.startWhen = {
      all: [
        { block: "SwingArmL", is: "sideways" },
        { block: "SwingArmL", position: { below: 10 } },
        { step: "nowhere", is: "done" },
        { after: "Carriage3.move.halfway" },
      ],
    };
    const m = messages(p);
    expect(m).toContain('"sideways" is not a state of SwingArmL (retracted, extending, extended, retracting)');
    expect(m).toContain("SwingArmL (pneumatic_cylinder) has no position to test");
    expect(m).toContain('no step named "nowhere"');
    expect(m).toContain('Carriage3.move has no moment "halfway" (started, done)');
  });

  it("checks actions in steps", () => {
    const p = sample("tackup-swing-arms");
    p.steps[1]!.actions = ["Carriage3.move", { do: "Carriage3.move", to: "nowhere" }, "SwingArmL.wave", { do: "Tack.run", to: 5 }];
    const m = messages(p);
    expect(m).toContain("Carriage3.move needs a target: write it as { do: Carriage3.move, to: <position> }");
    expect(m).toContain('"nowhere" is not a named position of Carriage3');
    expect(m).toContain('SwingArmL (pneumatic_cylinder) has no action "wave" (extend, retract)');
    expect(m).toContain("Tack.run does not take a target");
  });

  it("reports a block missing a value, and a PLC value that is not set", () => {
    const p = sample("tackup-swing-arms");
    delete p.blocks[3]!.params.valve_response;
    delete p.plc.scanTime;
    const issues = validateProject(p, library, config, APP);
    expect(issues.some((i) => i.severity === "error" && i.message.startsWith("no value"))).toBe(true);
    expect(issues.some((i) => i.severity === "warning" && i.where === "plc.scanTime")).toBe(true);
  });
});

describe("parameter values", () => {
  it("come only from the project file and do not move when company defaults change", () => {
    const p = sample("tackup-swing-arms");
    const def = library.blocks.get("pneumatic_cylinder@1")!;
    const changed = structuredClone(config);
    changed.blocks.pneumatic_cylinder!.valve_response = 99;
    const r = resolveParams(def, p.blocks[3]!, changed).find((x) => x.id === "valve_response")!;
    expect(r.value).toEqual({ min: 10, typ: 15, max: 25 });
    expect(r.currentDefault).toEqual({ min: 99, typ: 99, max: 99 });
    expect(r.differsFromDefault).toBe(true);
  });
});
