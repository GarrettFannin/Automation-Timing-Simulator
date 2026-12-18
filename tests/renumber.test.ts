import { describe, expect, it } from "vitest";
import { renumberSteps } from "../src/edit/renumber.js";
import { simulateAllModes } from "../src/engine/results.js";
import { validateProject } from "../src/validateProject.js";
import { APP, CYL, config, library, projectFromYaml, sample } from "./helpers.js";

const cyc = (p: Parameters<typeof simulateAllModes>[0]) => {
  const r = simulateAllModes(p, library).results;
  return [r.min.steady?.cycleMs, r.typ.steady?.cycleMs, r.max.steady?.cycleMs, r.typ.run.status];
};

// a, then two parallel steps b and c, then d. List order a, c, b, d; on the chart b is left of c.
const machine = (sim = "nextCycleStarts: afterCycle") => projectFromYaml(`
format: ats-project
formatVersion: 1
savedWith: "${APP}"
name: r
plc: { scanTime: 10, inputDelay: 0, outputDelay: 0 }
simulation: { parts: 6, ${sim} }
blocks:
  - { id: A, type: pneumatic_cylinder@1, params: ${CYL} }
  - { id: B, type: pneumatic_cylinder@1, params: ${CYL} }
  - { id: C, type: pneumatic_cylinder@1, params: ${CYL} }
steps:
  - { id: a, name: Step A, layout: { x: 40, y: 0 }, actions: [A.extend] }
  - { id: c, name: Step C, layout: { x: 300, y: 160 }, actions: [C.extend] }
  - { id: b, name: Step B, layout: { x: 40, y: 175 }, startWhen: { step: a, is: done }, actions: [B.extend] }
  - { id: d, name: Step D, layout: { x: 40, y: 320 }, startWhen: { all: [ { step: b, is: done }, { step: c, is: done } ] }, actions: [A.retract, B.retract, C.retract] }
`);

describe("renumbering steps", () => {
  it("orders top to bottom, left to right within a row, without touching names or ids", () => {
    const p = machine();
    const r = renumberSteps(p);
    expect(r.changed).toBe(true);
    expect(r.project.steps.map((s) => s.id)).toEqual(["a", "b", "c", "d"]);
    expect(r.project.steps.map((s) => s.name)).toEqual(["Step A", "Step B", "Step C", "Step D"]);
  });

  it("writes out what the old order meant, so results are the same", () => {
    for (const sim of ["nextCycleStarts: afterCycle", "nextCycleStarts: free"]) {
      const p = machine(sim);
      const r = renumberSteps(p);
      expect(validateProject(r.project, library, config, APP).filter((i) => i.severity === "error")).toEqual([]);
      expect(cyc(r.project)).toEqual(cyc(p));
    }
    const r = renumberSteps(machine());
    expect(r.kept).toEqual(['"Step C" starts when "Step A" is done']);
  });

  it("leaves an already ordered machine alone, and keeps the samples' results", () => {
    expect(renumberSteps(sample("tackup-swing-arms")).changed).toBe(false);
    const w = sample("weld-line");
    const r = renumberSteps(w);
    expect(cyc(r.project)).toEqual(cyc(w));
  });

  it("never puts a step before one it waits for: it stays below and is reported", () => {
    const w = sample("weld-line");
    w.steps.find((s) => s.id === "pick")!.layout = { x: 40, y: 500 };
    w.steps.find((s) => s.id === "out")!.layout = { x: 40, y: 100 };
    const r = renumberSteps(w, ["Unload"]);
    expect(r.changed).toBe(false);
    expect(r.heldBack).toEqual(['"Part out" stays after "Robot unloads", which it waits for']);
  });

  it("renumbers each subsystem on its own", () => {
    const w = sample("weld-line");
    // make Load's two last steps parallel, drawn right-to-left
    const back = w.steps.find((s) => s.id === "pusher_back")!;
    back.startWhen = { step: "load_part", is: "done" };
    back.layout = { x: 40, y: 160 };
    w.steps.find((s) => s.id === "push_in")!.layout = { x: 300, y: 160 };
    w.steps.find((s) => s.id === "load_part")!.layout = { x: 40, y: 0 };
    const r = renumberSteps(w, ["Load", "Weld"]);
    expect(r.project.steps.map((s) => s.id).slice(0, 3)).toEqual(["load_part", "pusher_back", "push_in"]);
    expect(r.project.steps.slice(3).map((s) => s.id)).toEqual(w.steps.slice(3).map((s) => s.id));
  });
});
