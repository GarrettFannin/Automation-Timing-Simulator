import { describe, expect, it } from "vitest";
import { checkLogic } from "../src/analysis/logic.js";
import { analyze, triangular } from "../src/analysis/sensitivity.js";
import { planMove } from "../src/engine/motion.js";
import { simulateAllModes } from "../src/engine/results.js";
import { renderHtml } from "../src/report/html.js";
import { APP, library, sample } from "./helpers.js";

const tackup = analyze(sample("tackup-swing-arms"), library, { samples: 100 })!;
const gain = (label: string) => tackup.speedups.find((s) => s.label === label)?.gainMs;

describe("what to speed up (Tack Up)", () => {
  it("the carriage speed is the bottleneck: 10% faster saves exactly the two shorter moves", () => {
    const slow = planMove(0, 3000, 300, 1500).durationMs;
    const fast = planMove(0, 3000, 330, 1500).durationMs;
    expect(tackup.speedups[0]!.label).toBe("Carriage3.speed");
    expect(gain("Carriage3.speed")).toBeCloseTo(2 * (slow - fast), 6);
  });

  it("a 10% shorter tack weld saves 200 ms; the arm tack (not on the critical path) saves nothing", () => {
    expect(gain("Tack.process_time")).toBeCloseTo(200, 6);
    expect(gain("ArmTack.process_time")).toBeCloseTo(0, 6);
  });

  it("does not list a group that gains no more than its best member", () => {
    expect(tackup.speedups.some((s) => s.label.startsWith("process_time on"))).toBe(false);
  });

  it("lists a group when speeding all of it gains more (clamp and slide both on the path)", () => {
    const clamp = analyze(sample("clamp-slide"), library, { samples: 0 })!;
    const group = clamp.speedups.find((s) => s.label === "extend_time on Clamp + Slide")!;
    const best = Math.max(...["Clamp.extend_time", "Slide.extend_time"].map((l) => clamp.speedups.find((s) => s.label === l)!.gainMs));
    expect(group.gainMs).toBeGreaterThan(best);
  });
});

describe("which uncertain values matter (Tack Up)", () => {
  it("the tack weld range 1500/2000/2500 ms moves the cycle by exactly 1 s", () => {
    const tack = tackup.sensitivity[0]!;
    expect(tack.label).toBe("Tack.process_time");
    expect(tack.swingMs).toBeCloseTo(1000, 6);
    expect(tack.cycleAtBestMs).toBeCloseTo(tackup.baseCycleMs - 500, 6);
  });
});

describe("spread", () => {
  it("is repeatable with the same seed and stays between best and worst case", () => {
    const again = analyze(sample("tackup-swing-arms"), library, { samples: 100 })!;
    expect(again.spread!.p50).toBe(tackup.spread!.p50);
    const all = simulateAllModes(sample("tackup-swing-arms"), library);
    expect(tackup.spread!.min).toBeGreaterThanOrEqual(all.results.min.steady!.cycleMs - 1e-6);
    expect(tackup.spread!.max).toBeLessThanOrEqual(all.results.max.steady!.cycleMs + 1e-6);
    expect(tackup.spread!.failed).toBe(0);
  });

  it("triangular draws run from min (u=0) through typ to max (u=1)", () => {
    const r = { min: 10, typ: 20, max: 40 };
    expect(triangular(r, 0)).toBe(10);
    expect(triangular(r, 1)).toBe(40);
    expect(triangular(r, (20 - 10) / (40 - 10))).toBeCloseTo(20, 9);
  });
});

describe("HTML report", () => {
  const html = (name: string) => {
    const p = sample(name);
    return renderHtml(p, library, simulateAllModes(p, library), checkLogic(p, library), analyze(p, library, { samples: 20 }), APP);
  };

  it("has results, timing bars, bit chart with a cursor, and the analysis", () => {
    const h = html("tackup-swing-arms");
    expect(h).toContain("<title>Tack Up swing arms and carriage 3 (example): simulation report</title>");
    expect(h).toContain("Timing bars");
    expect(h).toContain("Bit chart");
    expect(h).toContain('class="cursor"');
    expect(h).toContain("What to speed up");
    expect(h).toContain("Carriage3.speed");
    expect(h).not.toContain("http");
  });

  it("marks parts complete on both charts and has the time-to-make-all-parts bars", () => {
    const h = html("tackup-swing-arms");
    expect(h.match(/✔ Parts complete/g)).toHaveLength(2); // timing bars and bit chart
    expect(h).toContain("✔ unload"); // the part-complete step's label
    expect(h).toContain("Time to make 12 parts");
    expect(h).toContain("Time to make all parts");
    expect(h.match(/class="pbar"/g)).toHaveLength(12);
    expect(h.match(/class="prodbar"/g)).toHaveLength(12); // own chart, own scale
  });

  it("shows broken rules and stuck steps", () => {
    expect(html("tackup-missing-interlock")).toContain("RULE BROKEN");
    const d = html("tackup-deadlock");
    expect(d).toContain("Cycle 1 never starts");
    expect(d).toContain('Deadlock at step &quot;arms_in&quot;');
  });
});

describe("timed process signals", () => {
  it("the complete signal drops when the next run starts", () => {
    const run = simulateAllModes(sample("tackup-swing-arms"), library).results.typ.run;
    const changes = run.trace.filter((e) => e.kind === "io" && e.ref === "Tack.complete").map((e) => e.value);
    expect(changes.slice(0, 4)).toEqual([false, true, false, true]);
  });
});
