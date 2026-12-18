import { describe, expect, it } from "vitest";
import { buildModel } from "../src/engine/model.js";
import { simulate } from "../src/engine/simulate.js";
import { simulateAllModes } from "../src/engine/results.js";
import { checkLogic } from "../src/analysis/logic.js";
import { validateProject } from "../src/validateProject.js";
import { APP, CYL, config, library, projectFromYaml, sample } from "./helpers.js";

const header = `
format: ats-project
formatVersion: 1
savedWith: "${APP}"
name: subsystems
plc: { scanTime: 10, inputDelay: 0, outputDelay: 0 }
simulation: { parts: 6, nextCycleStarts: afterCycle }
`;
const proc = (id: string, ms: number, sub: string) => `  - { id: ${id}, type: timed_process@2, subsystem: ${sub}, params: { process_time: ${ms}, retentive: false } }`;
const errors = (yaml: string) => validateProject(projectFromYaml(yaml), library, config, APP).filter((i) => i.severity === "error").map((i) => i.message);
const warnings = (yaml: string) => validateProject(projectFromYaml(yaml), library, config, APP).filter((i) => i.severity === "warning").map((i) => i.message);

/** A (1000 ms) -> buffer (cap) -> B (bMs). */
const twoStations = (bMs: number, cap = 2) => `${header}
subsystems: [ { id: A, name: Station A }, { id: B, name: Station B } ]
buffers: [ { id: Q, capacity: ${cap} } ]
blocks:
${proc("PA", 1000, "A")}
${proc("PB", bMs, "B")}
steps:
  - { id: a_work, subsystem: A, partLoaded: true, putsInto: Q, actions: [PA.run] }
  - { id: b_work, subsystem: B, takesFrom: Q, partComplete: true, actions: [PB.run] }
`;

describe("subsystems run at the same time", () => {
  it("the slower subsystem sets the pace; the other waits at the buffer", () => {
    const p = projectFromYaml(twoStations(3000));
    expect(errors(twoStations(3000))).toEqual([]);
    const report = simulateAllModes(p, library);
    const st = report.results.typ.steady!;
    expect(report.results.typ.run.status).toBe("ok");
    // B: 3000 ms run + one scan to start the next cycle
    expect(st.cycleMs).toBe(3010);
    expect(st.bottleneck).toBe("B");
    const a = st.subsystems!.find((x) => x.id === "A")!;
    const b = st.subsystems!.find((x) => x.id === "B")!;
    expect(a.ownCycleMs).toBe(1010);
    expect(b.ownCycleMs).toBe(3010);
    expect(a.blocked).toBeGreaterThan(0.6);
    expect(b.starved).toBe(0);
    expect(st.buffers![0]!.maxLevel).toBe(2);
  });

  it("a faster downstream subsystem is starved", () => {
    const st = simulateAllModes(projectFromYaml(twoStations(400)), library).results.typ.steady!;
    expect(st.cycleMs).toBe(1010);
    expect(st.bottleneck).toBe("A");
    const b = st.subsystems!.find((x) => x.id === "B")!;
    expect(b.starved).toBeGreaterThan(0.5);
  });

  it("each part goes through the buffer: levels and parts out", () => {
    const r = simulate(buildModel(projectFromYaml(twoStations(3000)), library, "typ"));
    expect(r.partsOut).toHaveLength(6);
    expect(r.partsIn).toHaveLength(6);
    const q = r.buffers[0]!;
    expect(Math.max(...q.levels.map(([, n]) => n))).toBe(2);
    expect(q.levels.at(-1)![1]).toBe(0);
  });

  it("the weld line sample: weld cell is the bottleneck", () => {
    const st = simulateAllModes(sample("weld-line"), library).results.typ.steady!;
    expect(st.bottleneck).toBe("Weld");
    expect(st.subsystems!.map((s) => Math.round(s.ownCycleMs))).toEqual([9052, 15902, 4028]);
    expect(Math.round(st.cycleMs)).toBe(15902);
  });

  it("a stuck subsystem says which buffer it waits for", () => {
    const yaml = twoStations(3000).replace("putsInto: Q, ", "");
    const r = simulate(buildModel(projectFromYaml(yaml), library, "typ"));
    expect(r.status).toBe("stuck");
    expect(r.stuck!.lines[0]).toBe('Station B: Cycle 1, step "b_work" cannot start: waiting for a part in buffer Q (it holds 0)');
  });
});

describe("subsystem checks", () => {
  it("every step names a subsystem, and a device belongs to one subsystem", () => {
    const yaml = `${header}
subsystems: [ { id: A }, { id: B } ]
blocks:
  - { id: C, type: pneumatic_cylinder@1, params: ${CYL} }
steps:
  - { id: a1, subsystem: A, actions: [C.extend] }
  - { id: b1, subsystem: B, actions: [C.retract] }
  - { id: x, actions: [] }
`;
    const e = errors(yaml);
    expect(e).toContain('this machine has subsystems: choose which one step "x" belongs to');
    expect(e.some((m) => m.startsWith("C is commanded by more than one subsystem (A: \"a1\", B: \"b1\")"))).toBe(true);
  });

  it("warns about a buffer nobody empties", () => {
    const w = warnings(twoStations(1000).replace("takesFrom: Q, ", ""));
    expect(w).toContain("parts are put into Q but no step takes them out, so it fills up and the subsystem putting them in stops");
  });

  it("finds a loop of buffers that start empty (carriers going round)", () => {
    const yaml = `${header}
subsystems: [ { id: A, name: Station A }, { id: B, name: Station B } ]
buffers: [ { id: Q1, capacity: 2 }, { id: Q2, capacity: 2 } ]
blocks:
${proc("PA", 1000, "A")}
${proc("PB", 1000, "B")}
steps:
  - { id: a_work, subsystem: A, takesFrom: Q2, putsInto: Q1, actions: [PA.run] }
  - { id: b_work, subsystem: B, takesFrom: Q1, putsInto: Q2, partComplete: true, actions: [PB.run] }
`;
    const f = checkLogic(projectFromYaml(yaml), library).filter((x) => x.kind === "deadlock");
    expect(f).toHaveLength(1);
    expect(f[0]!.title).toBe("Deadlock between subsystems: Station A, Station B wait for each other's parts");
    // with carriers in the loop it runs
    const ok = yaml.replace("{ id: Q2, capacity: 2 }", "{ id: Q2, capacity: 2, initial: 2 }");
    expect(checkLogic(projectFromYaml(ok), library).filter((x) => x.kind === "deadlock")).toEqual([]);
    expect(simulate(buildModel(projectFromYaml(ok), library, "typ")).status).toBe("ok");
  });

  it("checks each subsystem's sequence on its own, titled with its name", () => {
    const yaml = `${header}
subsystems: [ { id: A, name: Station A }, { id: B, name: Station B } ]
blocks:
  - { id: C, type: pneumatic_cylinder@1, subsystem: A, params: ${CYL} }
${proc("PB", 1000, "B")}
steps:
  - { id: a1, subsystem: A, startWhen: { step: a2, is: done }, actions: [C.extend] }
  - { id: a2, subsystem: A, actions: [C.retract] }
  - { id: b1, subsystem: B, startWhen: { block: C, is: extended }, actions: [PB.run] }
`;
    const f = checkLogic(projectFromYaml(yaml), library);
    expect(f.map((x) => x.title)).toContain('Station A: Deadlock: steps wait for each other in a loop ("a1", "a2")');
    // B reads C, a device of another subsystem: left to the simulation, no false "never starts"
    expect(f.some((x) => x.title.startsWith("Station B"))).toBe(false);
  });
});
