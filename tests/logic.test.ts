import { describe, expect, it } from "vitest";
import { checkLogic } from "../src/analysis/logic.js";
import { validateProject } from "../src/validateProject.js";
import { APP, CYL, config, library, projectFromYaml, sample } from "./helpers.js";

const findings = (name: string) => checkLogic(sample(name), library);

function check(body: string) {
  const project = projectFromYaml(`
format: ats-project
formatVersion: 1
savedWith: "${APP}"
name: test
plc: { scanTime: 10, inputDelay: 0, outputDelay: 0 }
${body}`);
  expect(validateProject(project, library, config, APP).filter((i) => i.severity === "error")).toEqual([]);
  // these small machines let cycles overlap on purpose; that warning has its own tests below
  return checkLogic(project, library).filter((f) => f.kind !== "cycles-overlap");
}
const cyl = (id: string, extra = "") => `  - { id: ${id}, type: pneumatic_cylinder@1, params: ${CYL}${extra} }`;

describe("sample machines", () => {
  it("finds nothing wrong with the Tack Up machine or the clamp sample", () => {
    expect(findings("tackup-swing-arms")).toEqual([]);
    expect(findings("clamp-slide")).toEqual([]);
  });

  it("finds the Tack Up deadlock before running, with the chain of waits", () => {
    const f = findings("tackup-deadlock");
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({ severity: "error", kind: "deadlock", title: 'Deadlock at step "arms_in"' });
    expect(f[0]!.lines).toEqual([
      '"arms_in" cannot start until Carriage3 position < 2500 mm (when its turn comes, Carriage3 is at 3000 mm).',
      'Only "carriage_home" makes that true, but:',
      '  "carriage_home" waits for "arms_in" to be done',
    ]);
  });

  it("names the actions no interlock protects when the interlocks are missing", () => {
    const f = findings("tackup-missing-interlock");
    expect(f.map((x) => x.kind)).toEqual(["unprotected-rule", "unprotected-rule", "unprotected-rule"]);
    expect(f.map((x) => x.title)).toEqual([
      'Rule "Swing arms vs carriage 3": Carriage3.move has no interlock protecting it',
      'Rule "Swing arms vs carriage 3": SwingArmL.extend has no interlock protecting it',
      'Rule "Swing arms vs carriage 3": SwingArmR.extend has no interlock protecting it',
    ]);
    expect(f[1]!.lines[1]).toContain("requires Carriage3 to be clear");
  });
});

describe("constructed problems", () => {
  it("a rule with \"any of\" branches needs protection on each branch", () => {
    // C must not extend while D is extended OR while E is extended. C's interlock only checks D.
    const f = check(`blocks:
${cyl("C", ", interlocks: [ { action: extend, requires: { block: D, is: retracted } } ]")}
${cyl("D")}
${cyl("E")}
rules:
  - name: C clash
    never: { any: [ { all: [ { block: C, is: extended }, { block: D, is: extended } ] }, { all: [ { block: C, is: extended }, { block: E, is: extended } ] } ] }
steps:
  - { id: a, actions: [C.extend, D.extend, E.extend] }
  - { id: b, actions: [C.retract, D.retract, E.retract] }
`).filter((x) => x.kind === "unprotected-rule");
    const c = f.find((x) => x.title.includes("C.extend"))!;
    expect(c).toBeDefined();
    expect(c.lines[0]).toContain("2 ways to become true");
    expect(c.lines).toContain("• E");
    expect(c.lines).not.toContain("• D");
  });

  it("steps that wait for each other in a loop", () => {
    const f = check(`blocks:
${cyl("C")}
steps:
  - { id: a, startWhen: { step: b, is: done }, actions: [C.extend] }
  - { id: b, actions: [C.retract] }
`);
    expect(f[0]).toMatchObject({ severity: "error", kind: "deadlock" });
    expect(f[0]!.lines).toEqual(['"a" waits for "b" to be done', '"b" waits for "a" to be done']);
  });

  it("a step that needs a state no step ever produces", () => {
    const f = check(`blocks:
${cyl("C")}
${cyl("D")}
steps:
  - { id: a, actions: [C.extend] }
  - { id: b, startWhen: { all: [ { step: a, is: done }, { block: D, is: extended } ] }, actions: [C.retract] }
`);
    const never = f.find((x) => x.kind === "never-starts")!;
    expect(never.title).toBe('Step "b" can never start');
    expect(never.lines[1]).toBe("When its turn comes, D is retracted, and no step that can still run makes that true.");
    expect(f.some((x) => x.kind === "unused" && x.title === "Block D is not used by any step")).toBe(true);
  });

  it("an interlock that can never be satisfied holds its action forever", () => {
    const f = check(`blocks:
${cyl("C", ", interlocks: [ { action: extend, requires: { block: D, is: extended }, name: C needs D out } ]")}
${cyl("D")}
steps:
  - { id: a, actions: [C.extend] }
  - { id: b, actions: [C.retract, D.retract] }
`);
    expect(f[0]).toMatchObject({ kind: "held-forever", title: 'C.extend in step "a" is held forever' });
    expect(f[0]!.lines[0]).toBe('C.extend in "a" is held by "C needs D out" until D is extended.');
  });

  it("a step that waits for something only its own actions do", () => {
    const f = check(`blocks:
${cyl("C")}
steps:
  - { id: a, startWhen: { block: C, is: extended }, actions: [C.extend] }
  - { id: b, actions: [C.retract] }
`);
    expect(f[0]).toMatchObject({ kind: "deadlock" });
    expect(f[0]!.lines[1]).toBe("Only its own actions make that true.");
  });

  it("an action commanded from a state it does not allow", () => {
    const f = check(`blocks:
${cyl("C", ", initialState: extending")}
steps:
  - { id: a, actions: [C.extend] }
`);
    expect(f[0]).toMatchObject({ kind: "may-fault", severity: "warning" });
    expect(f[0]!.lines[0]).toBe("When the step's turn comes for the first part, C is extending; extend is allowed from: retracted, retracting.");
  });

  it("completion conditions and signals that can never be true", () => {
    const f = check(`blocks:
${cyl("C")}
${cyl("D")}
signals:
  DOut: { block: D, is: extended }
steps:
  - { id: a, actions: [C.extend, D.retract], completesWhen: { block: D, is: extended } }
  - { id: b, actions: [C.retract] }
`);
    expect(f.map((x) => x.title)).toEqual(['Step "a" can never complete', "Signal DOut can never be on"]);
  });

  it("does not report waits that other steps resolve (no deadlock)", () => {
    // b waits for C extended, which a (before it) produces: fine.
    const f = check(`blocks:
${cyl("C")}
steps:
  - { id: a, actions: [C.extend] }
  - { id: b, startWhen: { all: [ { step: a, is: started }, { block: C, is: extended } ] }, actions: [C.retract] }
`);
    expect(f).toEqual([]);
  });
});

describe("cycles overlapping on shared devices", () => {
  const machine = (simulation: string, firstStart = "") => `
simulation: { ${simulation} }
blocks:
  - id: X
    type: servo_axis@1
    params: { speed: 100, accel: 0, settle: 0 }
    positions: { a: 0, b: 1000 }
${cyl("C")}
steps:
  - { id: out, name: Move out, actions: [{ do: X.move, to: b }]${firstStart} }
  - { id: back, name: Move back, actions: [{ do: X.move, to: a }] }
  - { id: clamp, name: Clamp, actions: [C.extend] }
  - { id: unclamp, name: Unclamp, actions: [C.retract], partComplete: true }
`;
  const overlap = (body: string) => {
    const project = projectFromYaml(`
format: ats-project
formatVersion: 1
savedWith: "${APP}"
name: test
plc: { scanTime: 10, inputDelay: 0, outputDelay: 0 }
${body}`);
    return checkLogic(project, library).filter((f) => f.kind === "cycles-overlap");
  };

  it("warns, by step title, when the next cycle can start while this one still uses the same device", () => {
    const f = overlap(machine("nextCycleStarts: free"));
    expect(f).toHaveLength(1);
    expect(f[0]!.title).toBe("Cycles overlap on X");
    expect(f[0]!.lines[0]).toBe('The next cycle\'s "out" can start while this cycle\'s "back" may still have to run.');
    expect(f[0]!.lines[2]).toContain('set Start to "one cycle at a time"');
  });

  it("is quiet with one cycle at a time, or when the first step waits for the previous cycle", () => {
    expect(overlap(machine("nextCycleStarts: afterCycle"))).toEqual([]);
    expect(overlap(machine("nextCycleStarts: free", ", startWhen: { step: back, is: done, part: previous }"))).toEqual([]);
  });
});

describe("list order", () => {
  it("follows the order steps run in, not the list order, to know where devices are", () => {
    // 'away' (listed last) runs before 'home'; 'clamp' needs the axis home
    const f = check(`blocks:
  - { id: X, type: servo_axis@1, params: { speed: 1000, accel: 0, settle: 0 }, positions: { home: 0, far: 3000 }, startPosition: home }
  - { id: C, type: pneumatic_cylinder@1, params: ${CYL}, interlocks: [ { action: extend, requires: { block: X, position: { below: 2500 } } } ] }
steps:
  - { id: home, startWhen: { step: away, is: done }, actions: [ { do: X.move, to: home } ] }
  - { id: clamp, startWhen: { step: home, is: done }, actions: [C.extend] }
  - { id: open, startWhen: { step: clamp, is: done }, actions: [C.retract] }
  - { id: away, startWhen: { step: open, is: done, part: previous }, actions: [ { do: X.move, to: far } ] }
`);
    expect(f.filter((x) => x.severity === "error")).toEqual([]);
  });
});
