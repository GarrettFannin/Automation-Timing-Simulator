import { describe, expect, it } from "vitest";
import { buildModel } from "../src/engine/model.js";
import { simulate } from "../src/engine/simulate.js";
import { validateProject } from "../src/validateProject.js";
import { APP, config, library, projectFromYaml } from "./helpers.js";

// scan 10 ms, no I/O delays: a step starts 10 ms after it is allowed to.
const header = (cycles = 1) => `
format: ats-project
formatVersion: 1
savedWith: "${APP}"
name: timers
plc: { scanTime: 10, inputDelay: 0, outputDelay: 0 }
simulation: { cycles: ${cycles} }
`;

function run(yaml: string, cycles = 2) {
  const project = projectFromYaml(yaml);
  const problems = validateProject(project, library, config, APP).filter((i) => i.severity === "error");
  expect(problems).toEqual([]);
  return simulate(buildModel(project, library, "typ"), { cycles });
}
const timer = (retentive = false, preset = 1000, extra = "") =>
  `  - id: T\n    type: timer@1\n    params: { preset: ${preset}, retentive: ${retentive} }\n${extra}`;
const stepOf = (r: ReturnType<typeof run>, id: string, part = 0) => r.steps.find((s) => s.step === id && s.part === part)!;
const ioAt = (r: ReturnType<typeof run>, ref: string) => r.trace.filter((e) => e.kind === "io" && e.ref === ref).map((e) => [e.t, e.value]);

describe("Timer block", () => {
  it("TON from steps: DN when the preset is reached", () => {
    const r = run(`${header()}
blocks:
${timer()}
steps:
  - { id: a, actions: [T.start] }
  - { id: b, startWhen: { block: T, is: done }, actions: [T.reset] }
`);
    expect(r.status).toBe("ok");
    expect(stepOf(r, "a").doneAt).toBe(1010);
    expect(stepOf(r, "b").startedAt).toBe(1020);
    expect(ioAt(r, "T.dn").slice(0, 3)).toEqual([[10, false], [1010, true], [1020, false]]);
  });

  it("a stop ends the action part-way: the step finishes, DN stays off, the record is marked", () => {
    const r = run(`${header()}
blocks:
${timer()}
steps:
  - { id: a, actions: [T.start, { do: T.stop, startWhen: { after: T.start.started, delay: 300 } }] }
`, 1);
    expect(r.status).toBe("ok");
    expect(stepOf(r, "a").doneAt).toBe(320);
    const rec = r.actions.find((x) => x.action === "start")!;
    expect(rec.stopped).toBe("stop");
    expect(rec.doneAt).toBe(320);
    expect(r.trace.some((e) => e.ref === "T.start.done")).toBe(false);
    expect(ioAt(r, "T.dn").some(([, v]) => v === true)).toBe(false);
  });

  it("RTO keeps the time it ran; the next start carries on", () => {
    const r = run(`${header()}
blocks:
${timer(true)}
steps:
  - { id: a, actions: [T.start, { do: T.stop, startWhen: { after: T.start.started, delay: 300 } }] }
  - { id: b, actions: [T.start] }
`, 1);
    // step a starts at 10; the stop comes 300 ms after the start + one scan
    expect(stepOf(r, "a").doneAt).toBe(320);
    // b starts at 330 and needs the remaining 690 ms
    expect(stepOf(r, "b").startedAt).toBe(330);
    expect(stepOf(r, "b").doneAt).toBe(1020);
  });

  it("TON clears the time on a stop", () => {
    const r = run(`${header()}
blocks:
${timer(false)}
steps:
  - { id: a, actions: [T.start, { do: T.stop, startWhen: { after: T.start.started, delay: 300 } }] }
  - { id: b, actions: [T.start] }
`, 1);
    expect(stepOf(r, "b").doneAt).toBe(1330);
  });

  it("a reset clears the time an RTO kept", () => {
    const r = run(`${header()}
blocks:
${timer(true)}
steps:
  - { id: a, actions: [T.start, { do: T.stop, startWhen: { after: T.start.started, delay: 300 } }] }
  - { id: b, actions: [T.reset] }
  - { id: c, actions: [T.start] }
`, 1);
    expect(stepOf(r, "c").startedAt).toBe(340);
    expect(stepOf(r, "c").doneAt).toBe(1340);
  });

  it("rung drive: times while IN is true, and a TON clears when IN drops before the preset", () => {
    const r = run(`${header()}
blocks:
${timer(false, 1000, "    inWhen: { step: work, is: running }\n")}
  - { id: P, type: timed_process@2, params: { process_time: 500, retentive: false } }
steps:
  - { id: work, actions: [P.run] }
`, 1);
    expect(r.status).toBe("ok");
    const rec = r.actions.find((x) => x.block === "T" && x.action === "start")!;
    expect(rec.byRung).toBe(true);
    expect(rec.stopped).toBe("stop");
    expect(ioAt(r, "T.dn").some(([, v]) => v === true)).toBe(false);
  });

  it("rung drive: DN comes on at the preset and clears when IN drops (TON)", () => {
    const r = run(`${header()}
blocks:
${timer(false, 300, "    inWhen: { step: work, is: running }\n")}
  - { id: P, type: timed_process@2, params: { process_time: 1000, retentive: false } }
steps:
  - { id: work, actions: [P.run] }
  - { id: next, actions: [P.reset] }
`, 1);
    // IN at work start (10) + one scan reaction -> timing from 20, DN at 320; work done at 1010, IN off at 1020
    expect(ioAt(r, "T.dn")).toEqual([[20, false], [320, true], [1020, false]]);
  });

  it("stop and reset work on the timed process and the manual operation", () => {
    const r = run(`${header()}
blocks:
  - { id: P, type: timed_process@2, params: { process_time: 1000, retentive: false } }
  - { id: M, type: manual_operation@2, params: { operation_time: 2000, retentive: true } }
steps:
  - { id: a, actions: [P.run, M.perform, { do: P.stop, startWhen: { after: P.run.started, delay: 200 } }, { do: M.stop, startWhen: { after: M.perform.started, delay: 500 } }] }
  - { id: b, actions: [M.perform] }
`, 1);
    expect(r.status).toBe("ok");
    expect(stepOf(r, "a").doneAt).toBe(520);
    // M kept 510 ms of its 2000
    expect(stepOf(r, "b").doneAt).toBe(530 + 1490);
  });

  it("explains a wait for DN when the timer was stopped first", () => {
    const r = run(`${header()}
blocks:
${timer()}
steps:
  - { id: a, actions: [T.start, { do: T.stop, startWhen: { after: T.start.started, delay: 300 } }] }
  - { id: b, startWhen: { block: T, is: done } }
`, 1);
    expect(r.status).toBe("stuck");
    expect(r.stuck!.lines.at(-1)).toBe("Note: T.start was stopped part-way at 320 ms (cycle 1), so it did not finish and its done did not come on.");
  });

  it("warns when a step's Complete when is already true as it starts", () => {
    const r = run(`${header().replace("outputDelay: 0", "outputDelay: 5")}
blocks:
  - { id: M, type: manual_operation@2, params: { operation_time: 1000, retentive: false } }
steps:
  - { id: a, name: Load, completesWhen: { block: M, is: idle }, actions: [M.perform] }
`, 1);
    expect(r.warnings.map((w) => w.text)).toContain(
      'Step "Load" finished as soon as it started (cycle 1): its "Complete when" (M is idle) was already true, so it did not wait for M.perform. To wait for the actions, leave "Complete when" empty, or wait for a moment such as M.perform.done.',
    );
  });
});

describe("timers in the logic check", () => {
  it("a step waiting for a rung-driven timer is not reported as never starting", async () => {
    const { checkLogic } = await import("../src/analysis/logic.js");
    const p = projectFromYaml(`${header()}
blocks:
${timer(false, 300, "    inWhen: { step: work, is: running }\n")}
  - { id: P, type: timed_process@2, params: { process_time: 1000, retentive: false } }
steps:
  - { id: work, actions: [P.run] }
  - { id: next, startWhen: { block: T, is: done }, actions: [P.reset] }
`);
    expect(checkLogic(p, library).filter((f) => f.kind !== "cycles-overlap")).toEqual([]);
  });
});
