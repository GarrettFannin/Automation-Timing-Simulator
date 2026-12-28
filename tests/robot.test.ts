import { describe, expect, it } from "vitest";
import { buildModel } from "../src/engine/model.js";
import { simulate } from "../src/engine/simulate.js";
import { validateProject } from "../src/validateProject.js";
import { APP, CYL, config, library, projectFromYaml } from "./helpers.js";

const header = `
format: ats-project
formatVersion: 1
savedWith: "${APP}"
name: robot
plc: { scanTime: 10, inputDelay: 0, outputDelay: 0 }
simulation: { cycles: 1 }
blocks:
  - { id: R, type: robot@1, params: { task_time: 1000 } }
  - { id: C, type: pneumatic_cylinder@1, params: ${CYL} }
`;
const check = (yaml: string) => validateProject(projectFromYaml(yaml), library, config, APP).filter((i) => i.severity === "error");
function run(yaml: string, mode: "min" | "typ" | "max" = "typ") {
  expect(check(yaml)).toEqual([]);
  return simulate(buildModel(projectFromYaml(yaml), library, mode), { cycles: 1 });
}
const step = (r: ReturnType<typeof run>, id: string) => r.steps.find((s) => s.step === id)!;

describe("Robot block and per-step action time", () => {
  it("uses the device's task time when the step gives none", () => {
    const r = run(`${header}steps:\n  - { id: a, actions: [R.move] }\n`);
    expect(step(r, "a").doneAt! - step(r, "a").startedAt!).toBe(1000);
  });

  it("each step can give the action its own time and words", () => {
    const r = run(`${header}steps:
  - { id: a, actions: [{ do: R.move, time: 2500, label: to fixture }] }
  - { id: b, startWhen: { step: a, is: done }, actions: [{ do: R.work, time: { min: 300, typ: 400, max: 900 }, label: weld }] }
`);
    expect(step(r, "a").doneAt! - step(r, "a").startedAt!).toBe(2500);
    expect(step(r, "b").doneAt! - step(r, "b").startedAt!).toBe(400);
    const acts = r.actions.filter((a) => a.block === "R");
    expect(acts.map((a) => a.label)).toEqual(["to fixture", "weld"]);
    const worst = run(`${header}steps:\n  - { id: b, actions: [{ do: R.work, time: { min: 300, typ: 400, max: 900 } }] }\n`, "max");
    expect(step(worst, "b").doneAt! - step(worst, "b").startedAt!).toBe(900);
  });

  it("time is refused on actions that are not one timed phase", () => {
    expect(check(`${header}steps:\n  - { id: a, actions: [{ do: C.extend, time: 50 }] }\n`).length).toBeGreaterThan(0);
    expect(check(`${header}steps:\n  - { id: a, actions: [{ do: R.move, time: { min: 5, typ: 2, max: 9 } }] }\n`).length).toBeGreaterThan(0);
  });

  it("a step with no actions that waits for its start condition is not flagged", () => {
    const p = projectFromYaml(`${header}steps:
  - { id: a, actions: [R.move] }
  - { id: b, startWhen: { afterStep: a, event: started, delay: 300 }, actions: [] }
`);
    expect(validateProject(p, library, config, APP).filter((i) => i.message.includes("completes as soon"))).toEqual([]);
  });
});

describe("TMH mast cell sample (real cell, 2026-12 cycle study)", () => {
  it("matches the study's own model: 118.2 s per kit in steady state", async () => {
    const { sample } = await import("./helpers.js");
    const p = sample("tmh-mast-cell");
    expect(validateProject(p, library, config, APP).filter((i) => i.severity === "error")).toEqual([]);
    const r = simulate(buildModel(p, library, "typ"));
    expect(r.status).toBe("ok");
    const { steadyState } = await import("../src/engine/results.js");
    expect(steadyState(r)!.cycleMs / 1000).toBeCloseTo(118.2, 1);
  });
  it("with the study's Program changes: 105.4 s per kit, as the study's model", async () => {
    const { sample } = await import("./helpers.js");
    const { steadyState } = await import("../src/engine/results.js");
    const p = sample("tmh-mast-cell-program-changes");
    expect(validateProject(p, library, config, APP).filter((i) => i.severity === "error")).toEqual([]);
    expect(steadyState(simulate(buildModel(p, library, "typ")))!.cycleMs / 1000).toBeCloseTo(105.4, 1);
  });
});

describe("Robot handshake bits", () => {
  it("start / busy / complete follow each task", () => {
    const r = run(`${header}steps:
  - { id: a, actions: [{ do: R.move, time: 1000 }] }
  - { id: b, startWhen: { step: a, is: done }, actions: [{ do: R.work, time: 500 }] }
`);
    const bits = (ref: string) => r.trace.filter((e) => e.kind === "io" && e.ref === ref).map((e) => [e.t, e.value]);
    const a = step(r, "a");
    const b = step(r, "b");
    expect(bits("R.busy")).toEqual([[a.startedAt, true], [a.doneAt, false], [b.startedAt, true], [b.doneAt, false]]);
    expect(bits("R.start")).toEqual([[a.startedAt, true], [a.doneAt, false], [b.startedAt, true], [b.doneAt, false]]);
    expect(bits("R.complete")).toEqual([[a.startedAt, false], [a.doneAt, true], [b.startedAt, false], [b.doneAt, true]]);
  });
});

describe("Part marker warnings", () => {
  const steps = (extra: string) => `${header.replace("simulation: { cycles: 1 }", "simulation: { parts: 2, nextCycleStarts: afterCycle }")}steps:\n${extra}`;
  it("warns when an empty step is both Part loaded and Part complete", async () => {
    const { checkLogic } = await import("../src/analysis/logic.js");
    const f = checkLogic(projectFromYaml(steps(`  - { id: step_1, partLoaded: true, partComplete: true, actions: [] }\n  - { id: a, actions: [R.move] }\n`)), library);
    expect(f.map((x) => x.title)).toContain("Step step_1 is both Part loaded and Part complete, and does nothing");
  });
  it("warns when the cycle-complete step does not wait for Part complete", async () => {
    const { checkLogic } = await import("../src/analysis/logic.js");
    const yaml = steps(`  - { id: a, partLoaded: true, actions: [R.move] }
  - { id: out, partComplete: true, startWhen: { step: a, is: done }, actions: [R.work] }
  - { id: side, startWhen: { step: a, is: started }, actions: [C.extend] }
`);
    const f = checkLogic(projectFromYaml(yaml), library);
    expect(f.map((x) => x.title)).toContain("The cycle can be complete before its part: side does not wait for out");
    const ok = checkLogic(projectFromYaml(yaml.replace("nextCycleStarts: afterCycle }", "nextCycleStarts: afterCycle, cycleCompleteStep: out }")), library);
    expect(ok.filter((x) => x.kind === "part-markers")).toEqual([]);
  });
});

describe("Start and Waited for (step table)", () => {
  it("names the gate that was met last, as the study's waterfall arrows", async () => {
    const { sample } = await import("./helpers.js");
    const { simulateAllModes } = await import("../src/engine/results.js");
    const { stepTimings } = await import("../src/engine/waits.js");
    const p = sample("tmh-mast-cell");
    const t = stepTimings(p, simulateAllModes(p, library).results.typ.run);
    expect(t.get("LH_W_tack")!.waitedFor).toBe("RH_angle done");
    expect(t.get("RB1_out")!.waitedFor).toBe("RB1_home done (previous cycle)");
    expect(t.get("IN_p2clear")!.waitedFor).toBe("RB1_inn started + 8 s");
    expect(t.get("RB1_pickR")!.waitedFor).toBe("RH_release done");
    // 0 = the previous kit's outfeed drop (its Part complete step): RB1 home 2 s, then the outers pick
    expect(t.get("RB1_out")!.startMs / 1000).toBeCloseTo(2.0, 1);
    expect(t.get("RB1_outfeed")!.doneMs! / 1000).toBeCloseTo(118.2, 1);
  });
  it("reports an interlock hold after the step started", async () => {
    const { sample } = await import("./helpers.js");
    const { simulateAllModes } = await import("../src/engine/results.js");
    const { stepTimings } = await import("../src/engine/waits.js");
    const p = sample("tmh-mast-cell-program-changes");
    const t = stepTimings(p, simulateAllModes(p, library).results.typ.run).get("LH_picture")!;
    expect(t.then.join()).toMatch(/Camera.work held 8\.6 s by its interlock: Weld_RH is working/);
  });
});

describe("Action times on the step boxes (00.22.06)", () => {
  it("gives each action its run time and the wait after the step started, with the reason", async () => {
    const { sample } = await import("./helpers.js");
    const { simulateAllModes } = await import("../src/engine/results.js");
    const { stepTimings } = await import("../src/engine/waits.js");
    const p = sample("tackup-swing-arms");
    const t = stepTimings(p, simulateAllModes(p, library).results.typ.run);
    const arms = t.get("arms_in")!;
    expect(arms.actions.map((a) => `${a.block}.${a.action}`)).toEqual(["SwingArmL.extend", "SwingArmR.extend"]);
    for (const a of arms.actions) {
      expect(a.runMs! / 1000).toBeCloseTo(1, 1);
      expect(a.waitMs / 1000).toBeGreaterThan(1);
      expect(a.why).toMatch(/interlock/);
    }
    const m = sample("tmh-mast-cell");
    const tm = stepTimings(m, simulateAllModes(m, library).results.typ.run);
    const pick = tm.get("LH_pick")!;
    expect(pick.actions[0]!.runMs! / 1000).toBeCloseTo((pick.doneMs! - pick.startMs) / 1000, 1);
  });
});
