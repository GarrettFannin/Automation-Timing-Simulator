import { describe, expect, it } from "vitest";
import { buildModel } from "../src/engine/model.js";
import { simulate } from "../src/engine/simulate.js";
import { steadyState } from "../src/engine/results.js";
import { buildLive } from "../src/live/timeline.js";
import { benchBuffers, benchProject, handshakesOf } from "../src/live/testbench.js";
import { library, projectFromYaml, sample, APP } from "./helpers.js";

describe("live view data", () => {
  it("answers what the weld line is doing at any time", () => {
    const p = sample("weld-line");
    const run = simulate(buildModel(p, library, "typ"));
    const live = buildLive(p, library, run);
    expect(live.subsystems.map((s) => s.name)).toEqual(["Load station", "Weld cell", "Unload"]);
    // at 5 s the operator is loading the first part; the weld cell is starved
    expect(live.subsystemAt("Load", 5000)).toMatchObject({ status: "running", step: "load_part", cycle: 0 });
    expect(live.subsystemAt("Weld", 5000)).toMatchObject({ status: "starved", buffer: "BufA" });
    expect(live.stateAt("Operator", 5000)).toBe("working");
    expect(live.actionAt("Operator", 5000)?.action).toBe("perform");
    // the weld timer is timing at 15 s, DN at 24 s
    expect(live.stateAt("WeldTimer", 15000)).toBe("timing");
    expect(live.ioAt("WeldTimer.tt", 15000)).toBe(true);
    const weldDone = live.lastOf("weld", 20000)!.doneAt!;
    expect(live.ioAt("WeldTimer.dn", weldDone)).toBe(true);
    expect(live.ioAt("WeldTimer.dn", weldDone - 1)).toBe(false);
    // Buffer A fills while the weld cell is busy; Load ends up blocked
    expect(live.bufferAt("BufA", 65000)).toBe(3);
    expect(live.subsystemAt("Load", 85000).status).toBe("blocked");
    expect(live.partsOutAt(29000)).toBe(1);
    expect(live.partsOutAt(run.endTime)).toBe(12);
    expect(live.devices.find((d) => d.id === "WeldTimer")).toMatchObject({ kind: "timer", preset: 15000 });
    expect(live.devices.find((d) => d.id === "Pusher")?.kind).toBe("cylinder");
  });

  it("animates an axis along its move profile", () => {
    const p = sample("tackup-swing-arms");
    const run = simulate(buildModel(p, library, "typ"));
    const live = buildLive(p, library, run);
    const m = run.moves[0]!;
    const mid = m.profile.t0 + m.profile.durationMs / 2;
    const pos = live.positionAt(m.block, mid);
    expect(pos).toBeGreaterThan(Math.min(m.profile.from, m.profile.to));
    expect(pos).toBeLessThan(Math.max(m.profile.from, m.profile.to));
    expect(live.commandedAt(m.block, mid)).toBe(m.profile.to);
    expect(live.positionAt(m.block, m.profile.t0 + m.profile.durationMs + 1)).toBe(m.profile.to);
  });
});

describe("test bench", () => {
  const weld = sample("weld-line");
  const bench = (o: Parameters<typeof benchProject>[2]) => {
    const b = benchProject(weld, "Weld", o);
    const run = simulate(buildModel(b.project, library, "typ"), { forced: b.forced });
    return { run, steady: run.status === "ok" ? steadyState(run, 1) : undefined };
  };

  it("lists the buffers the subsystem uses", () => {
    expect(benchBuffers(weld, "Weld")).toEqual({ takes: ["BufA"], puts: ["BufB"] });
  });

  it("with parts always ready and always taken, gives the subsystem's own cycle", () => {
    const { run, steady } = bench({ supply: {}, exit: {}, forced: {}, cycles: 6 });
    expect(run.status).toBe("ok");
    expect(Math.round(steady!.cycleMs)).toBe(15902);
  });

  it("a slow supply starves it", () => {
    const { run, steady } = bench({ supply: { BufA: { mode: "every", ms: 20000 } }, exit: {}, forced: {}, cycles: 6 });
    expect(run.status).toBe("ok");
    expect(steady!.cycleMs).toBeGreaterThan(20000);
    const weldSub = steady!.subsystems!.find((s) => s.id === "Weld")!;
    expect(weldSub.starved).toBeGreaterThan(0.15);
  });

  it("no supply: stuck, waiting for a part", () => {
    const { run } = bench({ supply: { BufA: { mode: "none" } }, exit: {}, forced: {}, cycles: 3 });
    expect(run.status).toBe("stuck");
    expect(run.stuck!.lines[0]).toContain("waiting for a part in buffer Buffer A");
  });

  it("forces a handshake on another subsystem off", () => {
    const p = projectFromYaml(`
format: ats-project
formatVersion: 1
savedWith: "${APP}"
name: hs
plc: { scanTime: 10, inputDelay: 0, outputDelay: 0 }
simulation: { parts: 4, nextCycleStarts: afterCycle }
subsystems: [ { id: A, name: Station A }, { id: B, name: Station B } ]
blocks:
  - { id: PA, type: timed_process@2, subsystem: A, params: { process_time: 1000, retentive: false } }
  - { id: PB, type: timed_process@2, subsystem: B, params: { process_time: 500, retentive: false } }
steps:
  - { id: a_work, subsystem: A, actions: [PA.run] }
  - { id: b_work, subsystem: B, startWhen: { block: PA, is: done }, partComplete: true, actions: [PB.run] }
`);
    const hs = handshakesOf(p, "B");
    expect(hs.map((h) => [h.text, h.owner])).toEqual([["PA is done", "Station A"]]);
    const on = benchProject(p, "B", { supply: {}, exit: {}, forced: {}, cycles: 3 });
    expect(simulate(buildModel(on.project, library, "typ"), { forced: on.forced }).status).toBe("ok");
    const off = benchProject(p, "B", { supply: {}, exit: {}, forced: { [hs[0]!.key]: false }, cycles: 3 });
    const r = simulate(buildModel(off.project, library, "typ"), { forced: off.forced });
    expect(r.status).toBe("stuck");
    expect(r.stuck!.lines[0]).toContain("PA is done (forced off)");
  });
});
