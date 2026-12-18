import { describe, expect, it } from "vitest";
import { buildModel } from "../src/engine/model.js";
import { simulate } from "../src/engine/simulate.js";
import { checkLogic } from "../src/analysis/logic.js";
import { validateProject } from "../src/validateProject.js";
import { describeCondition } from "../src/schema/condition.js";
import { APP, CYL, config, library, projectFromYaml } from "./helpers.js";

// two axes on one rail, 1000 mm/s, no acceleration; scan 10 ms, no I/O delays
const machine = (x: number, y: number, yExtra: string, steps: string, rules = "") => `
format: ats-project
formatVersion: 1
savedWith: "${APP}"
name: rail
plc: { scanTime: 10, inputDelay: 0, outputDelay: 0 }
simulation: { cycles: 1 }
blocks:
  - { id: X, type: servo_axis@1, params: { speed: 1000, accel: 0, settle: 0 }, positions: { a: 0, b: 1000, start: ${x} }, startPosition: start }
  - { id: Y, type: servo_axis@1, params: { speed: 1000, accel: 0, settle: 0 }, positions: { a: 0, b: 1000, start: ${y}, mid: 500, near: 200 }, startPosition: start${yExtra} }
steps:
${steps}
${rules}`;

function run(yaml: string) {
  const p = projectFromYaml(yaml);
  expect(validateProject(p, library, config, APP).filter((i) => i.severity === "error")).toEqual([]);
  return { p, r: simulate(buildModel(p, library, "typ"), { cycles: 1 }) };
}

describe("distance between two axes", () => {
  it("reads as a sentence", () => {
    expect(describeCondition({ block: "Y", distance: { to: "X", above: 600 } })).toBe("Y is more than 600 mm from X");
    expect(describeCondition({ block: "Y", distance: { to: "X", below: 50, offset: -20, commanded: true } })).toBe(
      "Y is within 50 mm of X - 20 mm (commanded positions)",
    );
  });

  it("an interlock holds a move while the two axes are within the distance, and releases the moment they are not", () => {
    // X at 1000 moves away to 0; Y at 1500 may only move once they are more than 600 mm apart (X at 900)
    const { r } = run(
      machine(1000, 1500, ", interlocks: [ { action: move, requires: { block: Y, distance: { to: X, above: 600 } } } ]", `  - { id: go, actions: [ { do: X.move, to: a }, { do: Y.move, to: b } ] }`),
    );
    expect(r.status).toBe("ok");
    const xs = r.actions.find((a) => a.block === "X")!;
    const ys = r.actions.find((a) => a.block === "Y")!;
    expect(ys.heldMs).toBeCloseTo(100, 3);
    expect(ys.startedAt).toBeCloseTo(xs.startedAt + 100, 3);
    expect(ys.heldBy).toBe("Y is more than 600 mm from X (they are 500 mm apart)");
  });

  it("a rule catches two axes coming too close in the middle of a move", () => {
    const { r } = run(
      machine(0, 1020, "", `  - { id: go, actions: [ { do: X.move, to: b } ] }`, `rules:\n  - { name: Rail collision, never: { block: X, distance: { to: Y, below: 50 } } }`),
    );
    expect(r.violations).toHaveLength(1);
    const xs = r.actions.find((a) => a.block === "X")!;
    expect(r.violations[0]!.t).toBeCloseTo(xs.startedAt + 970, 3);
  });

  it("on commanded positions, an interlock compares the move's own target", () => {
    const il = ", interlocks: [ { action: move, requires: { block: Y, distance: { to: X, above: 300, commanded: true } } } ]";
    expect(run(machine(0, 1500, il, `  - { id: go, actions: [ { do: Y.move, to: mid } ] }`)).r.status).toBe("ok");
    const stuck = run(machine(0, 1500, il, `  - { id: go, actions: [ { do: Y.move, to: near } ] }`)).r;
    expect(stuck.status).toBe("stuck");
    expect(stuck.stuck!.lines[0]).toContain("held by interlock: Y is more than 300 mm from X (commanded positions) (they are 200 mm apart)");
  });

  it("only compares axes", () => {
    const p = projectFromYaml(
      machine(0, 0, "", `  - { id: go, actions: [ C.extend ] }`, `rules:\n  - { name: r, never: { block: X, distance: { to: C, below: 50 } } }`).replace(
        "steps:",
        `  - { id: C, type: pneumatic_cylinder@1, params: ${CYL} }\nsteps:`,
      ),
    );
    expect(validateProject(p, library, config, APP).map((i) => i.message)).toContain("C (pneumatic_cylinder) has no position to compare");
  });

  it("the logic check sees an interlock on the distance as protecting the rule", () => {
    const rule = `rules:\n  - { name: Rail collision, never: { block: X, distance: { to: Y, below: 100 } } }`;
    const steps = `  - { id: go, actions: [ { do: X.move, to: b } ] }\n  - { id: back, actions: [ { do: Y.move, to: a } ] }`;
    const bare = checkLogic(projectFromYaml(machine(0, 1500, "", steps, rule)), library).filter((f) => f.kind === "unprotected-rule");
    expect(bare.map((f) => f.title)).toEqual(['Rule "Rail collision": X.move has no interlock protecting it', 'Rule "Rail collision": Y.move has no interlock protecting it']);
    const guarded = machine(0, 1500, ", interlocks: [ { action: move, requires: { block: Y, distance: { to: X, above: 100 } } } ]", steps, rule);
    expect(checkLogic(projectFromYaml(guarded), library).filter((f) => f.kind === "unprotected-rule").map((f) => f.title)).toEqual([
      'Rule "Rail collision": X.move has no interlock protecting it',
    ]);
  });
});
