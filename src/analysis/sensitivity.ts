import type { ParamKind } from "../schema/block.js";
import type { ProjectFile } from "../schema/project.js";
import { type Range, type RangeInput, toRange } from "../schema/time.js";
import type { BlockLibrary } from "../load.js";
import { buildModel, pick, type Picker } from "../engine/model.js";
import { steadyState } from "../engine/results.js";
import { simulate } from "../engine/simulate.js";
import { definitionFor } from "../validateProject.js";

/**
 * Answers three questions about the steady-state cycle time (typical values unless stated):
 * 1. What to speed up: how much the cycle gains if one value (or a group of equal values) is 10% faster.
 * 2. Sensitivity: how far the cycle moves when one uncertain value goes from its best to its worst.
 * 3. Spread: the cycle time over many runs with every uncertain value drawn at random (min / typ / max).
 */

interface ValueInfo {
  ref: string;
  kind: ParamKind;
  range: Range;
  /** block type + param, to group equal values on several blocks */
  group?: string;
  /** shown instead of ref */
  label?: string;
}

export interface SensitivityItem {
  label: string;
  range: Range;
  unit: string;
  cycleAtBestMs?: number;
  cycleAtWorstMs?: number;
  /** worst minus best, ms */
  swingMs: number;
  failed?: string;
}

export interface SpeedupItem {
  label: string;
  /** cycle time saved by making it 10% faster, ms */
  gainMs: number;
  gainPct: number;
  failed?: string;
}

export interface Spread {
  runs: number;
  failed: number;
  min: number;
  p5: number;
  p50: number;
  p95: number;
  max: number;
  /** sorted cycle times of the runs that finished, ms */
  values: number[];
}

export interface Analysis {
  baseCycleMs: number;
  speedups: SpeedupItem[];
  sensitivity: SensitivityItem[];
  spread?: Spread;
}

const UNIT: Record<ParamKind, string> = { time: "ms", fraction: "", distance: "mm", speed: "mm/s", accel: "mm/s²", bool: "" };

const short = (t: string) => (t.length > 24 ? `${t.slice(0, 23).trimEnd()}…` : t);

function collectValues(project: ProjectFile, library: BlockLibrary): ValueInfo[] {
  const out: ValueInfo[] = [];
  for (const b of project.blocks) {
    const def = definitionFor(library, b.type);
    if (!def) continue;
    for (const p of def.params) {
      const v = b.params[p.id];
      if (v === undefined || typeof v === "boolean") continue;
      out.push({ ref: `${b.id}.${p.id}`, kind: p.kind, range: toRange(v), group: `${def.type}.${p.id}` });
    }
  }
  // action times given in a step (robot moves, weld times, ...)
  const seen = new Set<string>();
  for (const st of project.steps)
    for (const c of st.actions) {
      if (typeof c === "string" || c.time === undefined) continue;
      const ref = `${st.id}.${c.do}`;
      if (seen.has(ref)) continue;
      seen.add(ref);
      out.push({ ref, kind: "time", range: toRange(c.time), label: `${st.id}: ${short(c.label ?? c.do)}` });
    }
  for (const key of ["scanTime", "inputDelay", "outputDelay"] as const) {
    const v = project.plc[key];
    if (v !== undefined) out.push({ ref: `plc.${key}`, kind: "time", range: toRange(v) });
  }
  return out;
}

/** Steady-state cycle time for a picker, or the reason it did not finish. */
function cycle(project: ProjectFile, library: BlockLibrary, picker: Picker, cycles?: number): { ms?: number; failed?: string } {
  const run = simulate(buildModel(project, library, "typ", picker), { cycles, trace: false });
  if (run.status !== "ok") return { failed: run.status };
  const st = steadyState(run);
  return st ? { ms: st.cycleMs } : { failed: "no steady state" };
}

/** Small, fast, seeded random generator (mulberry32) so results repeat run to run. */
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Triangular distribution between min and max, most likely at typ. */
export function triangular(r: Range, u: number): number {
  if (r.max <= r.min) return r.typ;
  const f = (r.typ - r.min) / (r.max - r.min);
  return u < f
    ? r.min + Math.sqrt(u * (r.max - r.min) * (r.typ - r.min))
    : r.max - Math.sqrt((1 - u) * (r.max - r.min) * (r.max - r.typ));
}

const percentile = (sorted: number[], p: number) => {
  if (!sorted.length) return NaN;
  const i = (sorted.length - 1) * p;
  const lo = Math.floor(i);
  const hi = Math.ceil(i);
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (i - lo);
};

export interface AnalyzeOptions {
  /** Cycles per run (default: from the project). */
  cycles?: number;
  /** Random runs for the spread (0 = skip). Default 200. */
  samples?: number;
  seed?: number;
  /** How much faster for the speed-up ranking. Default 0.10 (10%). */
  speedup?: number;
}

export function analyze(project: ProjectFile, library: BlockLibrary, options: AnalyzeOptions = {}): Analysis | undefined {
  const it = analysisRuns(project, library, options);
  for (;;) {
    const r = it.next();
    if (r.done) return r.value;
  }
}

/**
 * Same as analyze, but gives the screen a moment between runs so the app stays responsive, and reports progress
 * (runs done, runs in all). Large machines take many seconds.
 */
export async function analyzeAsync(
  project: ProjectFile,
  library: BlockLibrary,
  options: AnalyzeOptions = {},
  onProgress?: (done: number, total: number) => void,
  cancelled?: () => boolean,
): Promise<Analysis | undefined> {
  const it = analysisRuns(project, library, options);
  let last = Date.now();
  for (;;) {
    const r = it.next();
    if (r.done) return r.value;
    if (cancelled?.()) return undefined;
    if (Date.now() - last > 40) {
      onProgress?.(r.value.done, r.value.total);
      await new Promise((res) => setTimeout(res, 0));
      last = Date.now();
    }
  }
}

interface Progress {
  done: number;
  total: number;
}

function* analysisRuns(project: ProjectFile, library: BlockLibrary, options: AnalyzeOptions): Generator<Progress, Analysis | undefined> {
  const parts = options.cycles;
  const typPick: Picker = (v, kind) => pick(v, kind, "typ");
  const progress: Progress = { done: 0, total: 1 };
  const step = function* (picker: Picker) {
    const r = cycle(project, library, picker, parts);
    progress.done++;
    yield progress;
    return r;
  };
  const base = yield* step(typPick);
  if (base.ms === undefined) return undefined;
  const baseMs = base.ms;
  const values = collectValues(project, library);
  const factor = options.speedup ?? 0.1;

  // ---- 1. speed-up gains, per value and per group of equal values on several blocks
  const faster = (refs: Set<string>): Picker => (v, kind, ref) => {
    const typ = pick(v, kind, "typ");
    if (!refs.has(ref)) return typ;
    if (kind === "time") return typ * (1 - factor);
    if (kind === "speed" || kind === "accel") return typ > 0 ? typ * (1 + factor) : typ;
    return typ;
  };
  const speedable = values.filter((v) => (v.kind === "time" || v.kind === "speed" || (v.kind === "accel" && v.range.typ > 0)) && v.range.typ > 0);
  const candidates: { label: string; refs: Set<string> }[] = speedable.map((v) => ({ label: v.label ?? v.ref, refs: new Set([v.ref]) }));
  const groups = new Map<string, ValueInfo[]>();
  for (const v of speedable) if (v.group) groups.set(v.group, [...(groups.get(v.group) ?? []), v]);
  for (const [group, members] of groups) {
    if (members.length < 2) continue;
    const blocks = members.map((m) => m.ref.split(".")[0]).join(" + ");
    candidates.push({ label: `${group.split(".")[1]} on ${blocks}`, refs: new Set(members.map((m) => m.ref)) });
  }
  const uncertain = values.filter((v) => v.range.max > v.range.min);
  const samples = options.samples ?? 200;
  progress.total = 1 + candidates.length + uncertain.length * 2 + (uncertain.length ? samples : 0);
  const measured: { refs: Set<string>; item: SpeedupItem }[] = [];
  for (const c of candidates) {
    const r = yield* step(faster(c.refs));
    if (r.ms === undefined) {
      measured.push({ refs: c.refs, item: { label: c.label, gainMs: 0, gainPct: 0, failed: r.failed } });
      continue;
    }
    const gainMs = baseMs - r.ms;
    measured.push({ refs: c.refs, item: { label: c.label, gainMs, gainPct: (gainMs / baseMs) * 100 } });
  }
  // A group (e.g. both swing arms) is only worth listing if speeding all of them gains more than the best one alone.
  const single = new Map(measured.filter((m) => m.refs.size === 1).map((m) => [[...m.refs][0]!, m.item.gainMs]));
  const speedups: SpeedupItem[] = measured
    .filter((m) => m.refs.size === 1 || m.item.failed || m.item.gainMs > Math.max(...[...m.refs].map((r) => single.get(r) ?? 0)) + 0.5)
    .map((m) => m.item)
    .sort((a, b) => b.gainMs - a.gainMs);

  // ---- 2. sensitivity: each uncertain value from its best to its worst, the rest typical
  const only = (ref: string, mode: "min" | "max"): Picker => (v, kind, r) => pick(v, kind, r === ref ? mode : "typ");
  const swings: SensitivityItem[] = [];
  for (const v of uncertain) {
    const best = yield* step(only(v.ref, "min"));
    const worst = yield* step(only(v.ref, "max"));
    const failed = best.failed ?? worst.failed;
    swings.push({
      label: v.label ?? v.ref,
      range: v.range,
      unit: UNIT[v.kind],
      cycleAtBestMs: best.ms,
      cycleAtWorstMs: worst.ms,
      swingMs: best.ms !== undefined && worst.ms !== undefined ? worst.ms - best.ms : NaN,
      failed,
    });
  }
  const sensitivity = swings.sort((a, b) => (Number.isNaN(b.swingMs) ? Infinity : Math.abs(b.swingMs)) - (Number.isNaN(a.swingMs) ? Infinity : Math.abs(a.swingMs)));

  // ---- 3. spread: random draws of every uncertain value
  let spread: Spread | undefined;
  if (samples > 0 && uncertain.length) {
    const random = rng(options.seed ?? 1);
    const results: number[] = [];
    let failed = 0;
    for (let i = 0; i < samples; i++) {
      const draws = new Map<string, number>();
      for (const v of uncertain) draws.set(v.ref, triangular(v.range, random()));
      const r = yield* step((v: RangeInput, kind, ref) => draws.get(ref) ?? pick(v, kind, "typ"));
      if (r.ms === undefined) failed++;
      else results.push(r.ms);
    }
    results.sort((a, b) => a - b);
    spread = {
      runs: samples,
      failed,
      min: results[0] ?? NaN,
      p5: percentile(results, 0.05),
      p50: percentile(results, 0.5),
      p95: percentile(results, 0.95),
      max: results[results.length - 1] ?? NaN,
      values: results,
    };
  }

  return { baseCycleMs: baseMs, speedups, sensitivity, spread };
}

const sec = (ms: number) => `${(ms / 1000).toFixed(2)} s`;
/** Short durations in ms, longer ones in s. */
const dur = (ms: number) => (Math.abs(ms) < 1000 ? `${Math.round(ms * 10) / 10} ms` : sec(ms));

export function formatAnalysis(a: Analysis | undefined, top = 6): string {
  if (!a) return "Analysis skipped: the typical case did not reach steady state.";
  const out: string[] = [];
  const gains = a.speedups.filter((s) => s.gainMs > 0.5);
  out.push("What to speed up (cycle time saved if this is 10% faster, everything else typical):");
  if (!gains.length) out.push("  nothing: no single value shortens the cycle (check the waits and holds above)");
  for (const s of gains.slice(0, top)) out.push(`  ${s.label.padEnd(38)}${`-${dur(s.gainMs)}`.padStart(10)}  (${s.gainPct.toFixed(1)}%)`);
  const failedSpeedups = a.speedups.filter((s) => s.failed);
  for (const s of failedSpeedups) out.push(`  ${s.label.padEnd(38)}  making it faster stops the machine (${s.failed})`);

  const swings = a.sensitivity.filter((s) => s.failed || Math.abs(s.swingMs) > 0.5);
  out.push("");
  out.push("Which uncertain values matter (cycle time with this value at its best and worst, everything else typical):");
  if (!swings.length) out.push("  none of the ranges change the cycle time");
  for (const s of swings.slice(0, top)) {
    const r = s.range;
    const range = `${r.min}/${r.typ}/${r.max}${s.unit ? " " + s.unit : ""}`;
    if (s.failed) out.push(`  ${s.label.padEnd(30)}${range.padEnd(22)} at one end the machine does not finish (${s.failed})`);
    else out.push(`  ${s.label.padEnd(30)}${range.padEnd(22)}${sec(s.cycleAtBestMs!)} to ${sec(s.cycleAtWorstMs!)}  (swing ${dur(Math.abs(s.swingMs))})`);
  }
  if (a.spread) {
    const sp = a.spread;
    out.push("");
    out.push(`Spread over ${sp.runs} random runs (every uncertain value drawn between its min and max, most often near typ):`);
    if (sp.values.length) {
      out.push(`  cycle time 5% ${sec(sp.p5)}   median ${sec(sp.p50)}   95% ${sec(sp.p95)}   (lowest ${sec(sp.min)}, highest ${sec(sp.max)})`);
    }
    if (sp.failed) out.push(`  ${sp.failed} run(s) did not finish (stuck, fault or no steady state): some combinations of values break the logic.`);
  }
  return out.join("\n");
}
