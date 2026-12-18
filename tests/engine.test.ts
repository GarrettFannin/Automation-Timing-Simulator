import { describe, expect, it } from "vitest";
import { buildModel } from "../src/engine/model.js";
import { simulateAllModes, steadyState } from "../src/engine/results.js";
import { simulate } from "../src/engine/simulate.js";
import { validateProject } from "../src/validateProject.js";
import { checkLogic } from "../src/analysis/logic.js";
import { APP, CYL, config, library, projectFromYaml, sample } from "./helpers.js";

/**
 * Hand-checked timings. PLC: 10 ms scan, no I/O delays, so a step starts 10 ms after its
 * condition becomes true. Cylinder strokes: 10 valve + 100 travel + 5 debounce = 115 ms.
 */
const header = (parts = 6) => `
format: ats-project
formatVersion: 1
savedWith: "${APP}"
name: test
plc: { scanTime: 10, inputDelay: 0, outputDelay: 0 }
simulation: { parts: ${parts} }
`;

function run(yaml: string, parts?: number) {
  const project = projectFromYaml(yaml);
  const problems = validateProject(project, library, config, APP).filter((i) => i.severity === "error");
  expect(problems).toEqual([]);
  return simulate(buildModel(project, library, "typ"), { cycles: parts });
}

describe("timing of steps and actions", () => {
  it("runs steps in order with one PLC scan between them", () => {
    const r = run(`${header(6)}
blocks:
  - { id: A, type: pneumatic_cylinder@1, params: ${CYL} }
steps:
  - id: out
    startWhen: { step: back, is: done, part: previous }
    actions: [A.extend]
  - id: back
    actions: [A.retract]
`);
    expect(r.status).toBe("ok");
    // part 1: out 10-125, back 135-250; next part starts 10 ms after that
    expect(r.cycleDone.slice(0, 3)).toEqual([250, 500, 750]);
    const st = steadyState(r)!;
    expect(st.cycleMs).toBeCloseTo(250, 9);
    expect(st.settled).toBe(true);
    expect(st.utilisation[0]).toMatchObject({ block: "A" });
    expect(st.utilisation[0]!.busy).toBeCloseTo(230 / 250, 9);
  });

  it("queues actions when a device is busy with another part", () => {
    // No condition on the previous part: the next part's extend queues behind this part's retract.
    const r = run(`${header(6)}
blocks:
  - { id: A, type: pneumatic_cylinder@1, params: ${CYL} }
steps:
  - { id: out, actions: [A.extend] }
  - { id: back, actions: [A.retract] }
`);
    expect(r.cycleDone.slice(0, 3)).toEqual([250, 490, 730]);
    const ext2 = r.actions.find((a) => a.action === "extend" && a.part === 1)!;
    expect(ext2).toMatchObject({ requestedAt: 135, startedAt: 250, queuedMs: 115 });
  });

  it("starts an action inside a step at another action's clear_for_motion", () => {
    const r = run(`${header(2)}
blocks:
  - { id: A, type: pneumatic_cylinder@1, params: ${CYL} }
  - { id: B, type: pneumatic_cylinder@1, params: ${CYL} }
steps:
  - id: both
    actions:
      - A.extend
      - { do: B.extend, startWhen: { after: A.extend.clear_for_motion } }
  - { id: back, actions: [A.retract, B.retract] }
`);
    const b = r.actions.find((a) => a.block === "B" && a.part === 0)!;
    // A starts at 10; clear at 10 + 10 + 0.5*100 = 70; B requested one scan later
    expect(b.startedAt).toBe(80);
    expect(r.steps.find((s) => s.step === "both" && s.part === 0)!.doneAt).toBe(195);
  });

  it("waits for an axis to pass a position and reports the wait", () => {
    const r = run(`${header(2)}
blocks:
  - id: X
    type: servo_axis@1
    params: { speed: 100, accel: 0, settle: 0 }
    positions: { a: 0, b: 1000 }
  - { id: C, type: pneumatic_cylinder@1, params: ${CYL} }
steps:
  - id: go
    startWhen: { step: cyl, is: done, part: previous }
    actions: [{ do: X.move, to: b }]
  - id: back
    actions: [{ do: X.move, to: a }]
  - id: cyl
    startWhen:
      all:
        - { step: back, is: started }
        - { block: X, position: { below: 500 } }
    actions: [C.extend]
`);
    const cyl = r.steps.find((s) => s.step === "cyl" && s.part === 0)!;
    // back starts at 10020 and passes 500 mm after 5 s: 15020; step starts one scan later
    expect(cyl.startedAt).toBeCloseTo(15030, 3);
    expect(cyl.waitMs).toBeCloseTo(5000, 3);
    expect(cyl.waitedFor).toEqual(["X position < 500 mm (it is at 1000 mm)"]);
  });
});

describe("commanded position", () => {
  const machine = (test: string) => `${header(2)}
blocks:
  - id: X
    type: servo_axis@1
    params: { speed: 100, accel: 0, settle: 0 }
    positions: { a: 0, b: 1000 }
  - { id: C, type: pneumatic_cylinder@1, params: ${CYL} }
steps:
  - id: go
    startWhen: { step: cyl, is: done, part: previous }
    actions: [{ do: X.move, to: b }]
  - id: back
    actions: [{ do: X.move, to: a }]
  - id: cyl
    startWhen:
      all:
        - { step: back, is: started }
        - ${test}
    actions: [C.extend]
`;

  it("is the target as soon as the move starts, while the axis is still on its way", () => {
    const r = run(machine("{ block: X, commanded: { below: 500 } }"));
    const back = r.actions.find((a) => a.block === "X" && a.step === "back" && a.part === 0)!;
    const cyl = r.steps.find((s) => s.step === "cyl" && s.part === 0)!;
    // the same machine with the actual position waits 5 s for the axis to pass 500 mm (test above)
    expect(back.startedAt).toBeCloseTo(10020, 3);
    expect(cyl.startedAt).toBeCloseTo(10030, 3);
  });

  it("starts as the start position and is reported as commanded when a step waits for it", () => {
    const r = run(`${header(2)}
blocks:
  - id: X
    type: servo_axis@1
    params: { speed: 100, accel: 0, settle: 0 }
    positions: { a: 0, b: 1000 }
    startPosition: b
  - { id: C, type: pneumatic_cylinder@1, params: ${CYL} }
steps:
  - id: cyl
    startWhen: { block: X, commanded: { below: 500 } }
    actions: [C.extend]
`);
    expect(r.status).toBe("stuck");
    expect(JSON.stringify(r.stuck)).toContain("X commanded position < 500 mm (it is commanded to 1000 mm)");
  });

  it("interlocks can use it, and the logic checks treat it like the target of the last move", () => {
    const p = projectFromYaml(machine("{ block: X, commanded: { below: 500 } }"));
    expect(validateProject(p, library, config, APP).filter((i) => i.severity === "error")).toEqual([]);
    expect(checkLogic(p, library).filter((f) => f.kind !== "cycles-overlap")).toEqual([]);
    p.steps[2]!.startWhen = { block: "X", commanded: { above: 2000 } } as never;
    const f = checkLogic(p, library);
    expect(f.map((x) => x.title)).toContain('Step "cyl" can never start');
  });
});

describe("Tack Up sample", () => {
  const report = simulateAllModes(sample("tackup-swing-arms"), library);

  it("reaches steady state in all three cases", () => {
    for (const m of ["min", "typ", "max"] as const) {
      expect(report.results[m].run.status).toBe("ok");
      expect(report.results[m].steady!.settled).toBe(true);
    }
  });

  it("typical cycle = carriage out + tack + carriage home + 3 PLC reactions", () => {
    // moves: 3000 mm at 300 mm/s, 1500 mm/s² = 10.2 s, + 50 settle; reaction = 2 in + 10 scan + 2 out
    expect(report.results.typ.steady!.cycleMs).toBeCloseTo(2 * 10250 + 2000 + 3 * 14, 6);
  });

  it("best case <= typical <= worst case, and carriage 3 is the busiest device", () => {
    const c = (m: "min" | "typ" | "max") => report.results[m].steady!.cycleMs;
    expect(c("min")).toBeLessThanOrEqual(c("typ"));
    expect(c("typ")).toBeLessThanOrEqual(c("max"));
    expect(report.results.typ.steady!.utilisation[0]!.block).toBe("Carriage3");
  });

  it("counts devices that work ahead on the next part (operator loads during the previous cycle)", () => {
    const op = report.results.typ.steady!.utilisation.find((u) => u.block === "Operator")!;
    expect(op.busy).toBeCloseTo(3110 / report.results.typ.steady!.cycleMs, 6);
  });
});

describe("logic errors", () => {
  it("reports a deadlock with what each step is waiting for", () => {
    const report = simulateAllModes(sample("tackup-deadlock"), library);
    const run = report.results.typ.run;
    expect(run.status).toBe("stuck");
    expect(run.stuck!.lines[0]).toBe(
      'Cycle 1, step "Swing arms in" cannot start. Waiting for: Carriage3 position < 2500 mm (it is at 3000 mm)',
    );
    expect(run.stuck!.lines[1]).toBe('Cycle 1, step "Carriage 3 home" cannot start. Waiting for: step "Swing arms in" done');
  });

  it("warns when an action does nothing because another part left the device in that state", () => {
    const r = run(`${header(4)}
blocks:
  - { id: A, type: pneumatic_cylinder@1, params: ${CYL} }
  - { id: P, type: timed_process@1, params: { process_time: 500 } }
steps:
  - { id: clamp, actions: [A.extend] }
  - { id: work, actions: [P.run] }
  - { id: release, actions: [A.retract] }
`);
    expect(r.warnings.map((w) => w.text)[0]).toContain("A.extend in step \"clamp\" did nothing in cycle 2");
  });

  it("also warns when an axis move does nothing because another part left the axis there", () => {
    const r = run(`${header(3)}
blocks:
  - id: X
    type: servo_axis@1
    params: { speed: 100, accel: 0, settle: 0 }
    positions: { a: 0, b: 1000 }
  - { id: P, type: timed_process@1, params: { process_time: 500 } }
steps:
  - { id: go, actions: [{ do: X.move, to: b }] }
  - { id: work, actions: [P.run] }
  - { id: back, actions: [{ do: X.move, to: a }] }
`);
    expect(r.warnings[0]!.text).toContain('X.move in step "go" did nothing in cycle 2: X was already at 1000 mm from cycle 1');
  });

  it("stops with a fault when an action is commanded from a state it does not allow", () => {
    const r = run(`${header(2)}
blocks:
  - { id: A, type: pneumatic_cylinder@1, params: ${CYL}, initialState: extending }
steps:
  - { id: out, actions: [A.extend] }
`);
    expect(r.status).toBe("fault");
    expect(r.message).toContain('A.extend was commanded while A was "extending"');
  });
});

describe("signals, interlocks and rules", () => {
  const twoDevices = (interlocks: string, rules = "", signals = "") => `${header(2)}
blocks:
  - id: X
    type: servo_axis@1
    params: { speed: 100, accel: 0, settle: 0 }
    positions: { a: 0, b: 1000 }
  - id: C
    type: pneumatic_cylinder@1
    params: ${CYL}
${interlocks}
${signals}
${rules}
steps:
  - id: go
    startWhen: { step: cyl_back, is: done, part: previous }
    actions: [{ do: X.move, to: b }]
  - id: back
    actions: [{ do: X.move, to: a }]
  - id: cyl
    startWhen: { step: back, is: started }
    actions: [C.extend]
  - id: cyl_back
    actions: [C.retract]
`;

  it("holds an action until its interlock is on, and records why (default: wait)", () => {
    const r = run(
      twoDevices(
        `    interlocks:\n      - { action: extend, requires: { signal: XClear } }`,
        "",
        "signals:\n  XClear: { block: X, position: { below: 500 } }",
      ),
    );
    expect(r.status).toBe("ok");
    const ext = r.actions.find((a) => a.block === "C" && a.action === "extend" && a.part === 0)!;
    // back starts 10020 (axis 10020-20020); cyl step starts 10030 and asks for C; X passes 500 at 15020
    expect(ext.requestedAt).toBeCloseTo(10030, 6);
    expect(ext.startedAt).toBeCloseTo(15020, 3);
    expect(ext.heldMs).toBeCloseTo(4990, 3);
    // the axis has been moving for 10 ms when the hold begins
    expect(ext.heldBy).toBe("XClear (X position < 500 mm (it is at 999 mm))");
  });

  it("whenTarget also holds moves that start above the line (old entering did not)", () => {
    const r = run(`${header(2)}
blocks:
  - id: X
    type: servo_axis@1
    params: { speed: 100, accel: 0, settle: 0 }
    positions: { a: 900, b: 1000 }
    startPosition: a
    interlocks:
      - { action: move, whenTarget: { above: 800 }, requires: { block: C, is: retracted } }
  - { id: C, type: pneumatic_cylinder@1, params: ${CYL}, initialState: extended }
steps:
  - id: go
    actions: [{ do: X.move, to: b }]
`);
    expect(r.status).toBe("stuck");
    expect(JSON.stringify(r.stuck)).toContain("C is retracted (it is extended)");
  });

  it("reads entering from files before 00.09.00 as whenTarget", () => {
    const p = projectFromYaml(`${header(2)}
blocks:
  - id: X
    type: servo_axis@1
    params: { speed: 100, accel: 0, settle: 0 }
    positions: { a: 0, b: 1000 }
    interlocks:
      - { action: move, entering: { above: 800 }, requires: { block: C, is: retracted } }
  - { id: C, type: pneumatic_cylinder@1, params: ${CYL} }
steps:
  - { id: go, actions: [{ do: X.move, to: b }] }
`);
    expect(p.blocks[0]!.interlocks[0]!.whenTarget).toEqual({ above: 800 });
    expect("entering" in p.blocks[0]!.interlocks[0]!).toBe(false);
  });

  it("explains an axis interlock that waits for its own commanded position", () => {
    const p = projectFromYaml(`${header(2)}
blocks:
  - id: X
    type: servo_axis@1
    params: { speed: 100, accel: 0, settle: 0 }
    positions: { a: 0, b: 1000 }
    interlocks:
      - { action: move, requires: { block: X, commanded: { above: 500 } } }
steps:
  - { id: go, actions: [{ do: X.move, to: b }] }
  - { id: back, actions: [{ do: X.move, to: a }] }
`);
    const warn = validateProject(p, library, config, APP).filter((i) => i.severity === "warning");
    expect(warn[0]!.message).toContain("tests X's own commanded position");
    const f = checkLogic(p, library).find((x) => x.kind === "deadlock")!;
    expect(f.lines.join("\n")).toContain("so this move waits for itself");
    expect(f.lines.join("\n")).toContain('"when its target is above / below"');
  });

  it("can fault instead of waiting", () => {
    const r = run(twoDevices(`    interlocks:\n      - { action: extend, requires: { block: X, position: { below: 500 } }, onBlocked: fault, name: C vs X }`));
    expect(r.status).toBe("fault");
    expect(r.message).toContain('C vs X: C.extend was commanded (step "cyl", cycle 1)');
  });

  it("whenTarget: only moves to a target in the range are interlocked", () => {
    // X may only move above 800 while C is retracted. Part 2's move to b waits for part 1's C.retract.
    const yaml = `${header(3)}
blocks:
  - id: X
    type: servo_axis@1
    params: { speed: 100, accel: 0, settle: 0 }
    positions: { a: 0, b: 1000 }
    interlocks:
      - { action: move, whenTarget: { above: 800 }, requires: { block: C, is: retracted } }
  - id: C
    type: pneumatic_cylinder@1
    params: ${CYL}
steps:
  - id: go
    startWhen: { step: back, is: done, part: previous }
    actions: [{ do: X.move, to: b }]
  - id: cyl
    actions: [C.extend]
  - id: back
    actions: [{ do: X.move, to: a }]
  - id: cyl_back
    startWhen: { afterStep: cyl, event: done, delay: 15000 }
    actions: [C.retract]
`;
    const r = run(yaml, 3);
    const go2 = r.actions.find((a) => a.action === "move" && a.part === 1 && a.step === "go")!;
    const ret1 = r.actions.find((a) => a.action === "retract" && a.part === 0)!;
    // part 2's move is asked for at 20155, but C is extended until part 1's retract finishes at 25260
    expect(go2.heldMs).toBeCloseTo(25260 - 20155, 6);
    expect(r.warnings).toEqual([]);
    expect(go2.startedAt).toBeCloseTo(ret1.doneAt, 6);
    expect(go2.heldBy).toBe("C is retracted (it is extended)");
  });

  it("reports a broken rule with the moment and the devices involved", () => {
    const r = run(
      twoDevices(
        "",
        "rules:\n  - name: C vs X\n    never: { all: [ { not: { block: C, is: retracted } }, { block: X, position: { above: 500 } } ] }",
      ),
    );
    expect(r.status).toBe("ok");
    expect(r.violations[0]).toMatchObject({ rule: "C vs X" });
    expect(r.violations[0]!.t).toBeCloseTo(10030, 6);
    expect(r.violations[0]!.detail).toContain('C extending (cycle 1, step "cyl")');
  });

  it("checks signals: unknown names, loops, and only device states / positions allowed", () => {
    const p = projectFromYaml(`${header(2)}
blocks:
  - { id: C, type: pneumatic_cylinder@1, params: ${CYL} }
signals:
  A: { signal: B }
  B: { all: [ { signal: A }, { block: C, is: extended } ] }
  S: { step: s, is: done }
  U: { signal: Nope }
steps:
  - { id: s, actions: [C.extend] }
`);
    const m = validateProject(p, library, config, APP).map((i) => i.message);
    expect(m).toContain("signals refer to each other in a loop: A -> B -> A");
    expect(m).toContain('no signal named "Nope"');
    expect(m.some((x) => x.startsWith("a signal can only test device states, positions and signals"))).toBe(true);
  });
});

describe("Tack Up with interlocks", () => {
  it("holds the arms until the carriage passes 2500 mm, without changing the cycle", () => {
    const report = simulateAllModes(sample("tackup-swing-arms"), library);
    const st = report.results.typ.steady!;
    expect(st.cycleMs).toBeCloseTo(2 * 10250 + 2000 + 3 * 14, 6);
    expect(report.results.typ.run.violations).toEqual([]);
    const hold = st.holds.find((h) => h.block === "SwingArmL")!;
    // arms requested 12 ms after carriage_home starts; carriage starts moving 2 ms after it and passes 2500 mm 1766.7 ms later
    expect(hold.heldMs).toBeCloseTo(2 + 200 + (470 / 300) * 1000 - 12, 3);
  });

  it("without the interlocks, the rule catches the collision", () => {
    const report = simulateAllModes(sample("tackup-missing-interlock"), library);
    const v = report.results.typ.run.violations;
    expect(v.length).toBe(12);
    expect(v[0]!.rule).toBe("Swing arms vs carriage 3");
    expect(v[0]!.detail).toContain('SwingArmL extending (cycle 1, step "Swing arms in")');
  });
});

describe("steps start by their own condition, not the list order", () => {
  const y = (steps: string) => `${header(4).replace("simulation: { parts: 4 }", "simulation: { parts: 4, nextCycleStarts: afterCycle }")}
blocks:
  - { id: A, type: pneumatic_cylinder@1, params: ${CYL} }
  - { id: B, type: pneumatic_cylinder@1, params: ${CYL} }
  - { id: C, type: pneumatic_cylinder@1, params: ${CYL} }
steps:
${steps}`;

  it("a step listed above the step it waits for still runs", () => {
    const r = run(
      y(`  - { id: a, actions: [A.extend] }
  - { id: c, startWhen: { step: b, is: done }, actions: [C.extend, A.retract, B.retract, C.retract] }
  - { id: b, startWhen: { step: a, is: done }, actions: [B.extend] }`),
    );
    expect(r.status).toBe("ok");
    const s = (id: string) => r.steps.find((x) => x.step === id && x.part === 0)!;
    expect(s("c").startedAt).toBe(s("b").doneAt! + 10);
  });

  it("entry steps all start each cycle together, after the previous cycle", () => {
    const r = run(
      y(`  - { id: a, actions: [A.extend] }
  - { id: b, startWhen: { block: C, is: retracted }, actions: [B.extend] }
  - { id: c, startWhen: { all: [ { step: a, is: done }, { step: b, is: done } ] }, actions: [A.retract, B.retract] }`),
    );
    expect(r.status).toBe("ok");
    const s = (id: string, p: number) => r.steps.find((x) => x.step === id && x.part === p)!;
    expect(s("b", 0).startedAt).toBe(s("a", 0).startedAt);
    // cycle 2's entry step b waits for cycle 1 to be complete, like a
    expect(s("b", 1).startedAt).toBe(s("a", 1).startedAt);
    expect(s("b", 1).startedAt).toBeGreaterThan(s("c", 0).doneAt!);
  });
});
