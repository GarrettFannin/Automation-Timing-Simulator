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
  /** Machines with subsystems: each subsystem's own cycle time and how it spent the steady-state window. */
  subsystems?: SubsystemSteady[];
  /** The subsystem with the longest own time per part (it sets the pace). */
  bottleneck?: string;
  buffers?: { id: string; name: string; capacity: number; averageLevel: number; maxLevel: number }[];
}

export interface SubsystemSteady {
  id: string;
  name: string;
  /**
   * Its own cycle time without waiting at buffers (median over its cycles), ms: how fast it could run on its own.
   * The subsystem with the longest time per part is the bottleneck.
   */
  ownCycleMs: number;
  /** ownCycleMs per part it handles. */
  ownPerPartMs: number;
  /** Shares of the window (0-1): waiting for a part (starved), waiting for room (blocked), the rest (working). */
  starved: number;
  blocked: number;
  working: number;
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
  let done = run.cycleDone.filter((t): t is number => t !== undefined);
  if (run.subsystems.length) {
    // Subsystems before the last one run out of work first (they have made all their parts). Measure while every
    // subsystem is still running: up to the last cycle start of the subsystem that stops first.
    const lastStarts = run.subsystems.map((s) => Math.max(...s.cycleStart.filter((t): t is number => t !== undefined)));
    const limit = Math.min(...lastStarts);
    const inside = done.filter((t) => t <= limit + EPS);
    if (inside.length >= 2) done = inside;
  }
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
  const multi = run.subsystems.length > 0;
  // with subsystems, cycle numbers differ between subsystems: use what happened in the window
  const inWindow = (t: number | undefined) => t !== undefined && t >= from - EPS && t < to - EPS;
  const steadySteps = multi ? run.steps.filter((s) => inWindow(s.startedAt)) : run.steps.filter((s) => s.part === lastPart);
  const waits = steadySteps
    .filter((s) => s.waitMs > EPS)
    .map((s: StepRecord) => ({ step: s.step, name: s.name, waitMs: s.waitMs, waitedFor: s.waitedFor }))
    .sort((a, b) => b.waitMs - a.waitMs);

  const holds = run.actions
    .filter((a) => (multi ? inWindow(a.startedAt) : a.part === lastPart) && a.heldMs > EPS)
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
  // ---- subsystems and buffers
  let subsystems: SubsystemSteady[] | undefined;
  let bottleneck: string | undefined;
  let buffers: SteadyState["buffers"];
  if (multi && windowMs > 0) {
    const overlap = (a: number, b: number | undefined) => Math.max(0, Math.min(b ?? run.endTime, to) - Math.max(a, from));
    subsystems = run.subsystems.map((sub) => {
      const starts = sub.cycleStart.filter((t): t is number => t !== undefined);
      // each cycle's length less the time it waited at buffers inside it
      const own: number[] = [];
      for (let k = 0; k + 1 < starts.length; k++) {
        const a = starts[k]!;
        const b = starts[k + 1]!;
        const waited = sub.waits.reduce((m, w) => m + Math.max(0, Math.min(w.to ?? run.endTime, b) - Math.max(w.from, a)), 0);
        own.push(b - a - waited);
      }
      own.sort((x, y) => x - y);
      const ownCycle = own.length ? own[Math.floor(own.length / 2)]! : NaN;
      const starved = sub.waits.filter((w) => w.kind === "starved").reduce((n, w) => n + overlap(w.from, w.to), 0) / windowMs;
      const blocked = sub.waits.filter((w) => w.kind === "blocked").reduce((n, w) => n + overlap(w.from, w.to), 0) / windowMs;
      const ownPerPart = ownCycle / Math.max(1, sub.partsPerCycle);
      return { id: sub.id, name: sub.name, ownCycleMs: ownCycle, ownPerPartMs: ownPerPart, starved, blocked, working: Math.max(0, 1 - starved - blocked) };
    });
    bottleneck = [...subsystems].filter((x) => !Number.isNaN(x.ownPerPartMs)).sort((a, b) => b.ownPerPartMs - a.ownPerPartMs)[0]?.id;
    buffers = run.buffers.map((bf) => {
      let area = 0;
      let max = 0;
      bf.levels.forEach(([t, n], i) => {
        const tEnd = bf.levels[i + 1]?.[0] ?? run.endTime;
        const o = Math.max(0, Math.min(tEnd, to) - Math.max(t, from));
        area += o * n;
        if (o > 0 || (t >= from && t < to)) max = Math.max(max, n);
      });
      return { id: bf.id, name: bf.name, capacity: bf.capacity, averageLevel: area / windowMs, maxLevel: max };
    });
  }

  return {
    ...(subsystems ? { subsystems, bottleneck, buffers } : {}),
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
