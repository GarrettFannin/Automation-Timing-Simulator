import type { BlockLibrary } from "../load.js";
import type { ProjectFile } from "../schema/project.js";
import { buildModel, type Mode } from "./model.js";
import { type SimRun, type StepRecord, simulate } from "./simulate.js";
import { cycleInfo } from "./cycle.js";

export interface SteadyState {
  /** Time between cycles once running steadily, ms. */
  cycleMs: number;
  /** True if the pattern repeated; false means the average of the last cycles is shown. */
  settled: boolean;
  /** Cycles per repeating pattern (1 normally; 2 if cycles alternate). */
  period: number;
  /** Parts each cycle finishes. */
  partsPerCycle: number;
  /** Cycle time divided by parts per cycle, ms. */
  perPartMs: number;
  /** Parts per hour at that cycle time. */
  partsPerHour: number;
  /**
   * Time a part spends in the machine, from its load step starting to its part-complete step finishing
   * (average over the parts finished in the steady-state cycle), ms.
   */
  partTimeMs: number;
  /** Time until the first part is finished, ms. */
  firstPartMs: number;
  /** Steady-state cycle used for the step chart and waiting, and the window used for busy share. */
  part: number;
  /** Measuring window used for utilisation. */
  window: { from: number; to: number };
  /** Share of the steady-state cycle each block is busy (0-1), highest first. */
  utilisation: { block: string; busy: number }[];
  /** Steps that waited in steady state, longest first. */
  waits: { step: string; name: string; waitMs: number; waitedFor: string[] }[];
  /** Actions held by interlocks in steady state, longest first. */
  holds: { block: string; action: string; step: string; heldMs: number; heldBy: string }[];
}

export interface ModeResult {
  run: SimRun;
  steady?: SteadyState;
  /** Time until the last of the parts asked for is out, if the run got that far, ms. */
  allPartsMs?: number;
  /** Per part (first in, first out): when it came out, and how long it took from loading to complete. */
  perPart: { n: number; outMs: number; productionMs?: number }[];
}

export interface SimulationReport {
  project: string;
  /** Cycles simulated. */
  cycles: number;
  /** Parts asked for: "time to make all parts" is measured to the last of these. */
  parts: number;
  partsPerCycle: number;
  results: Record<Mode, ModeResult>;
}

const EPS = 1e-6;

export function steadyState(run: SimRun, partsPerCycle = 1): SteadyState | undefined {
  const done = run.cycleDone.filter((t): t is number => t !== undefined);
  const n = done.length;
  if (n < 2) return undefined;

  let period = 0;
  for (let p = 1; p <= 4 && 3 * p + 1 <= n; p++) {
    const w = (k: number) => done[n - 1 - k * p]! - done[n - 1 - (k + 1) * p]!;
    const [w1, w2, w3] = [w(0), w(1), w(2)];
    const tol = EPS * Math.max(1, w1);
    if (Math.abs(w1 - w2) < tol && Math.abs(w2 - w3) < tol) {
      period = p;
      break;
    }
  }
  const settled = period > 0;
  let cycleMs: number;
  let from: number;
  // Measure one repeat before the end: the run stops after the last part, so in the very last cycle
  // devices that already work on the next part (which is never simulated) would look idle.
  let endIndex: number;
  if (settled) {
    cycleMs = (done[n - 1]! - done[n - 1 - period]!) / period;
    endIndex = n - 1 - period;
    from = done[endIndex - period]!;
  } else {
    const half = Math.max(1, Math.floor(n / 2));
    cycleMs = (done[n - 1]! - done[n - 1 - half]!) / half;
    endIndex = n - 1;
    from = done[n - 1 - half]!;
    period = half;
  }
  const to = done[endIndex]!;
  const windowMs = to - from;

  const busy = new Map<string, number>();
  for (const a of run.actions) {
    const s = Math.max(a.startedAt, from);
    const e = Math.min(a.doneAt, to);
    if (e > s) busy.set(a.block, (busy.get(a.block) ?? 0) + (e - s));
  }
  const blocksSeen = new Set(run.actions.map((a) => a.block));
  const utilisation = [...blocksSeen]
    .map((block) => ({ block, busy: windowMs > 0 ? (busy.get(block) ?? 0) / windowMs : 0 }))
    .sort((a, b) => b.busy - a.busy);

  const lastPart = endIndex;
  const steadySteps = run.steps.filter((s) => s.part === lastPart);
  const waits = steadySteps
    .filter((s) => s.waitMs > EPS)
    .map((s: StepRecord) => ({ step: s.step, name: s.name, waitMs: s.waitMs, waitedFor: s.waitedFor }))
    .sort((a, b) => b.waitMs - a.waitMs);

  const holds = run.actions
    .filter((a) => a.part === lastPart && a.heldMs > EPS)
    .map((a) => ({ block: a.block, action: a.action, step: a.step, heldMs: a.heldMs, heldBy: a.heldBy ?? "" }))
    .sort((a, b) => b.heldMs - a.heldMs);

  const ppc = Math.max(1, partsPerCycle);
  const production = productionTimes(run).filter((p) => p.cycle === lastPart && p.productionMs !== undefined);
  const lastStart = run.cycleStart[lastPart];
  const partTimeMs = production.length
    ? production.reduce((a, p) => a + p.productionMs!, 0) / production.length
    : lastStart !== undefined
      ? done[endIndex]! - lastStart
      : NaN;
  return {
    cycleMs,
    settled,
    period,
    partsPerCycle: ppc,
    perPartMs: cycleMs / ppc,
    partsPerHour: cycleMs > 0 ? (3_600_000 / cycleMs) * ppc : Infinity,
    partTimeMs,
    firstPartMs: run.partsOut[0]?.t ?? done[0]!,
    part: lastPart,
    window: { from, to },
    utilisation,
    waits,
    holds,
  };
}

/** Runs best case (min), typical and worst case (max). */
export function simulateAllModes(project: ProjectFile, library: BlockLibrary, cycles?: number): SimulationReport {
  const info = cycleInfo(project);
  const nCycles = cycles ?? info.cyclesToRun;
  const parts = cycles !== undefined ? cycles * info.partsPerCycle : info.partsWanted;
  const results = {} as Record<Mode, ModeResult>;
  for (const mode of ["min", "typ", "max"] as const) {
    const run = simulate(buildModel(project, library, mode), { cycles: nCycles });
    results[mode] = {
      run,
      steady: run.status === "ok" ? steadyState(run, info.partsPerCycle) : undefined,
      allPartsMs: timeToMake(run, parts),
      perPart: productionTimes(run)
        .filter((p) => p.n <= parts)
        .map(({ n, outMs, productionMs }) => ({ n, outMs, productionMs })),
    };
  }
  return { project: project.name, cycles: nCycles, parts, partsPerCycle: info.partsPerCycle, results };
}

/**
 * Every part that came out, numbered in order, with how long it took from loading to complete.
 * Parts are matched first in, first out: the n-th part out is the n-th part loaded.
 */
export function productionTimes(run: SimRun): { n: number; cycle: number; outMs: number; productionMs?: number }[] {
  const out: { n: number; cycle: number; outMs: number; productionMs?: number }[] = [];
  for (const ev of run.partsOut) {
    for (let k = ev.total - ev.count + 1; k <= ev.total; k++) {
      const loadedAt = run.partsIn.find((p) => p.total >= k)?.t;
      out.push({ n: k, cycle: ev.cycle, outMs: ev.t, productionMs: loadedAt !== undefined && loadedAt <= ev.t ? ev.t - loadedAt : undefined });
    }
  }
  return out;
}

/** When the n-th part came out, or undefined if the run did not get that far. */
export function timeToMake(run: SimRun, n: number): number | undefined {
  if (n <= 0) return undefined;
  return run.partsOut.find((p) => p.total >= n)?.t;
}
