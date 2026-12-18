import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { cycleInfo } from "../src/engine/cycle.js";
import { productionTimes, simulateAllModes, timeToMake } from "../src/engine/results.js";
import { ProjectFile } from "../src/schema/project.js";
import { projectToYaml } from "../src/edit/model.js";
import { validateProject } from "../src/validateProject.js";
import { APP, CYL, config, library, projectFromYaml } from "./helpers.js";

/**
 * Two cylinders, 10 ms scan, no I/O delay: each step takes 10 ms to start plus a 115 ms stroke = 125 ms.
 * Step 1 finishes 1 part, step 3 finishes 2 parts: 3 parts per cycle.
 */
const machine = (simulation: string) => `
format: ats-project
formatVersion: 1
savedWith: "${APP}"
name: test
plc: { scanTime: 10, inputDelay: 0, outputDelay: 0 }
simulation: { ${simulation} }
blocks:
  - { id: A, type: pneumatic_cylinder@1, params: ${CYL} }
  - { id: B, type: pneumatic_cylinder@1, params: ${CYL} }
steps:
  - { id: s1, name: Left part out, actions: [A.extend], partComplete: true }
  - { id: s2, name: Left back, actions: [A.retract] }
  - { id: s3, name: Two parts out, actions: [B.extend], partComplete: 2 }
  - { id: s4, name: Right back, actions: [B.retract] }
`;

describe("cycles and parts", () => {
  it("counts every part-complete step, with its count", () => {
    const info = cycleInfo(projectFromYaml(machine("parts: 7")));
    expect(info.partsPerCycle).toBe(3);
    expect(info.partSteps.map((s) => [s.id, s.count])).toEqual([["s1", 1], ["s3", 2]]);
    expect(info.cyclesToRun).toBe(3); // 7 parts need 3 cycles
    expect(info.partsWanted).toBe(7);
    const byCycles = cycleInfo(projectFromYaml(machine("cycles: 4")));
    expect([byCycles.cyclesToRun, byCycles.partsWanted]).toEqual([4, 12]);
  });

  it("refuses cycles and parts together", () => {
    expect(ProjectFile.safeParse(parse(machine("cycles: 4, parts: 12"))).success).toBe(false);
  });

  it("one cycle at a time: the next cycle starts one scan after the cycle-complete step", () => {
    const report = simulateAllModes(projectFromYaml(machine("cycles: 4, nextCycleStarts: afterCycle")), library);
    const typ = report.results.typ;
    expect(typ.run.status).toBe("ok");
    expect(typ.run.cycleStart.slice(0, 3)).toEqual([10, 510, 1010]);
    expect(typ.steady!.cycleMs).toBeCloseTo(500, 9);
    expect(typ.steady!.partsPerCycle).toBe(3);
    expect(typ.steady!.perPartMs).toBeCloseTo(500 / 3, 9);
    expect(typ.steady!.partsPerHour).toBeCloseTo((3_600_000 / 500) * 3, 6);
    // parts out: cycle 1 at 10 + 115 = 125 (1) and 375 (+2), cycle 2 at 625 (4) and 875 (6) ...
    expect(typ.run.partsOut.slice(0, 4).map((p) => [p.t, p.total])).toEqual([[125, 1], [375, 3], [625, 4], [875, 6]]);
    expect(typ.steady!.firstPartMs).toBe(125);
    expect(report.parts).toBe(12);
    expect(typ.allPartsMs).toBe(1875); // 12th part: cycle 4's two-part step, 3 x 500 + 375
    expect(timeToMake(typ.run, 7)).toBe(1125); // cycle 3's first step: 2 x 500 + 125
  });

  it("free: the next cycle starts as soon as its first step may, and the device is shared", () => {
    const report = simulateAllModes(projectFromYaml(machine("cycles: 4, nextCycleStarts: free")), library);
    // cycle 2's first step only waits for cycle 1's first step (one cycle at a time per step), so it starts early
    expect(report.results.typ.run.cycleStart[1]).toBeLessThan(510);
  });

  it("warns when no step is marked, and counts the last step as one part", () => {
    const p = projectFromYaml(machine("cycles: 4").replace(", partComplete: true", "").replace(", partComplete: 2", ""));
    expect(validateProject(p, library, config, APP).map((i) => i.message)[0]).toContain("no step is marked Part complete");
    expect(cycleInfo(p).partSteps).toEqual([{ id: "s4", index: 3, count: 1 }]);
  });

  it("reads partDoneStep from files before 00.10.00 as Part complete on that step, and saves it that way", () => {
    const old = machine("parts: 6").replace("simulation: { parts: 6 }", "simulation: { parts: 6, partDoneStep: s2 }")
      .replace(", partComplete: true", "").replace(", partComplete: 2", "");
    const p = projectFromYaml(old);
    expect(p.steps.map((s) => s.partComplete)).toEqual([undefined, true, undefined, undefined]);
    expect(projectToYaml(p)).not.toContain("partDoneStep");
    expect(projectToYaml(p)).toContain("partComplete: true");
  });
});

describe("parts loaded and production time", () => {
  it("pairs parts first in, first out: production time is load step start to part complete", () => {
    // s1 loads 3 parts at its start (10 ms into each cycle); they come out at 125 (1) and 375 (2) in the same cycle
    const p = projectFromYaml(machine("cycles: 4, nextCycleStarts: afterCycle").replace("{ id: s1, name: Left part out,", "{ id: s1, name: Left part out, partLoaded: 3,"));
    const report = simulateAllModes(p, library);
    const run = report.results.typ.run;
    expect(run.partsIn.slice(0, 2).map((x) => [x.t, x.total])).toEqual([[10, 3], [510, 6]]);
    expect(productionTimes(run).slice(0, 4).map((x) => [x.n, x.productionMs])).toEqual([[1, 115], [2, 365], [3, 365], [4, 115]]);
    expect(report.results.typ.perPart).toHaveLength(12);
    // steady-state "time in machine": the average over the parts of one steady cycle = (115 + 365 + 365) / 3
    expect(report.results.typ.steady!.partTimeMs).toBeCloseTo(845 / 3, 9);
  });

  it("with no step marked, all parts of a cycle enter at the first step", () => {
    const info = cycleInfo(projectFromYaml(machine("cycles: 4")));
    expect(info.loadSteps).toEqual([{ id: "s1", index: 0, count: 3 }]);
  });

  it("warns when a cycle loads a different number of parts than it completes", () => {
    const p = projectFromYaml(machine("cycles: 4").replace("{ id: s1, name: Left part out,", "{ id: s1, name: Left part out, partLoaded: true,"));
    expect(validateProject(p, library, config, APP).map((i) => i.message)).toContain(
      "each cycle loads 1 part but completes 3: check the Part loaded and Part complete counts (production times pair parts first in, first out)",
    );
  });
});
