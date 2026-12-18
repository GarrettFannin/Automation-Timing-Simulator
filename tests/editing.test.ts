import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { cleanId, newProject, placeBlock, projectToYaml, renameEverywhere } from "../src/edit/model.js";
import { extractTemplate, insertTemplate, TemplateFile } from "../src/edit/templates.js";
import { simulateAllModes } from "../src/engine/results.js";
import { ProjectFile } from "../src/schema/project.js";
import { validateProject } from "../src/validateProject.js";
import { APP, config, library, sample } from "./helpers.js";

const errors = (p: ProjectFile) => validateProject(p, library, config, APP).filter((i) => i.severity === "error");

describe("placing blocks", () => {
  it("writes every value from today's company defaults, with a unique id", () => {
    const def = library.blocks.get("pneumatic_cylinder@1")!;
    const a = placeBlock(def, config, []);
    const b = placeBlock(def, config, [a.id]);
    expect([a.id, b.id]).toEqual(["PneumaticCylinder", "PneumaticCylinder_2"]);
    expect(a.type).toBe("pneumatic_cylinder@1");
    expect(Object.keys(a.params).sort()).toEqual(def.params.map((p) => p.id).sort());
    expect(a.params.valve_response).toEqual({ min: 10, typ: 15, max: 25 });
  });

  it("gives axis blocks a home position", () => {
    const s = placeBlock(library.blocks.get("servo_axis@1")!, config, []);
    expect(s.positions).toEqual({ home: 0 });
    expect(s.startPosition).toBe("home");
  });

  it("a new project with one placed block and a step that uses it is valid", () => {
    const p = newProject("New machine", config, APP);
    const c = placeBlock(library.blocks.get("pneumatic_cylinder@1")!, config, []);
    p.blocks.push(c);
    p.steps[0]!.actions.push(`${c.id}.extend`);
    p.steps.push({ id: "step_2", name: "Step 2", actions: [`${c.id}.retract`] });
    expect(errors(p)).toEqual([]);
    expect(simulateAllModes(p, library).results.typ.run.status).toBe("ok");
  });
});

describe("saving", () => {
  it.each(["tackup-swing-arms", "tackup-missing-interlock", "tackup-deadlock", "clamp-slide"])("%s reads back exactly as saved", (name) => {
    const p = sample(name);
    const back = ProjectFile.parse(parse(projectToYaml(p)));
    expect(back).toEqual(p);
  });

  it("writes ranges and short conditions on one line and quotes the version", () => {
    const y = projectToYaml(sample("tackup-swing-arms"));
    expect(y).toContain('savedWith: "00.04.00"');
    expect(y).toContain("settle: { min: 20, typ: 50, max: 100 }");
    expect(y).toContain("- { block: SwingArmL, is: retracted }");
    expect(y).not.toContain("interlocks: []");
  });
});

describe("renaming", () => {
  it("renames a block everywhere: interlocks, signals, rules, steps and moments", () => {
    const p = renameEverywhere(sample("tackup-swing-arms"), { blocks: new Map([["Carriage3", "Carriage4"]]) });
    const y = projectToYaml(p);
    expect(y).not.toContain("Carriage3");
    expect(errors(p)).toEqual([]);
    const before = simulateAllModes(sample("tackup-swing-arms"), library).results.typ.steady!.cycleMs;
    expect(simulateAllModes(p, library).results.typ.steady!.cycleMs).toBeCloseTo(before, 9);
  });
});

describe("station templates", () => {
  const source = sample("tackup-swing-arms");
  const tpl = extractTemplate(source, ["arms_in", "arm_tack", "arms_out"], "Swing arm pair", APP);

  it("takes the steps, the blocks they use and the signals their interlocks need", () => {
    expect(tpl.steps.map((s) => s.id)).toEqual(["arms_in", "arm_tack", "arms_out"]);
    expect(tpl.blocks.map((b) => b.id)).toEqual(["SwingArmL", "SwingArmR", "ArmTack"]);
    expect(Object.keys(tpl.signals)).toEqual(["CarriageClear"]);
    // the rule also involves Carriage3, which is not in the template
    expect(tpl.rules).toEqual([]);
    expect(TemplateFile.parse(parse(projectToYaml(tpl as never)))).toEqual(tpl);
  });

  it("inserting into a machine that already has those names renames them everywhere", () => {
    const { project, renamed } = insertTemplate(source, tpl, { x: 0, y: 400 });
    expect(renamed).toContain("SwingArmL -> SwingArmL_2");
    expect(renamed).toContain("arms_in -> arms_in_2");
    expect(renamed).toContain("CarriageClear -> CarriageClear_2");
    const armsIn2 = project.steps.find((s) => s.id === "arms_in_2")!;
    expect(armsIn2.actions).toEqual(["SwingArmL_2.extend", "SwingArmR_2.extend"]);
    expect(project.blocks.find((b) => b.id === "SwingArmL_2")!.interlocks[0]!.requires).toEqual({ signal: "CarriageClear_2" });
    expect(errors(project)).toEqual([]);
  });
});

describe("diagram positions", () => {
  it("move with a renamed signal and survive saving", () => {
    const p = sample("tackup-swing-arms");
    expect(p.diagram?.signals.ArmsClear).toEqual({ x: 1060, y: 160 });
    const r = renameEverywhere(p, { signals: new Map([["ArmsClear", "ArmsOut"]]) });
    expect(r.diagram?.signals.ArmsOut).toEqual({ x: 1060, y: 160 });
    expect(r.diagram?.signals.ArmsClear).toBeUndefined();
    expect(ProjectFile.parse(parse(projectToYaml(r)))).toEqual(r);
  });
});

describe("starter templates", () => {
  it("read and insert cleanly", async () => {
    const { readFileSync, readdirSync } = await import("node:fs");
    const files = readdirSync("templates").filter((f) => f.endsWith(".atstemplate.yaml"));
    expect(files.length).toBeGreaterThan(0);
    for (const f of files) {
      const t = TemplateFile.parse(parse(readFileSync(`templates/${f}`, "utf8")));
      const { project } = insertTemplate(sample("tackup-swing-arms"), t);
      expect(errors(project)).toEqual([]);
    }
  });
});

describe("ids typed in the editor", () => {
  it("are cleaned up into valid ids instead of being refused", () => {
    expect(cleanId("Move home", "step")).toBe("Move_home");
    expect(cleanId("Move-Home 2", "step")).toBe("Move_Home_2");
    expect(cleanId("2nd move", "step")).toBe("s_2nd_move");
    expect(cleanId("Clamp-Left cyl", "block")).toBe("Clamp_Left_cyl");
    expect(cleanId("  Arms clear! ", "signal")).toBe("Arms_clear");
    expect(cleanId("###", "block")).toBe("");
  });
});

describe("titles", () => {
  it("step ids may have capitals, like devices", async () => {
    const { projectFromYaml, APP } = await import("./helpers.js");
    const p = projectFromYaml(`
format: ats-project
formatVersion: 1
savedWith: "${APP}"
name: t
steps:
  - { id: Load_Part_1, actions: [] }
  - { id: WELD, startWhen: { step: Load_Part_1, is: done }, actions: [] }
blocks: []
`);
    expect(p.steps.map((s) => s.id)).toEqual(["Load_Part_1", "WELD"]);
  });

  it("turns names and labels into titles, renamed everywhere", async () => {
    const { namesToTitles } = await import("../src/edit/model.js");
    const { sample } = await import("./helpers.js");
    const p = sample("tackup-swing-arms");
    const r = namesToTitles(p);
    expect(r.kept).toEqual([]);
    expect(r.project.steps.every((s) => s.name === undefined)).toBe(true);
    expect(r.project.steps.find((s) => s.id === "Swing_arms_in")).toBeDefined();
    const { simulateAllModes } = await import("../src/engine/results.js");
    const { library } = await import("./helpers.js");
    expect(simulateAllModes(r.project, library).results.typ.steady!.cycleMs).toBe(simulateAllModes(p, library).results.typ.steady!.cycleMs);
  });
});
