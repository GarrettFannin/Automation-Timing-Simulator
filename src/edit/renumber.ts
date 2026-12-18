import type { Condition } from "../schema/condition.js";
import type { ProjectFile, Step } from "../schema/project.js";
import { cycleInfo } from "../engine/cycle.js";
import { flowOrder } from "./flowNumbers.js";

/** Where a step box sits on the step chart (the editor's default when it has never been moved). */
export const stepPosition = (s: Step, indexInChart: number) => s.layout ?? { x: 40, y: 30 + indexInChart * 130 };

/** Boxes whose tops are this close (px) count as one row, read left to right. */
const ROW = 40;
/** Boxes whose left edges are this close (px) count as one column, read top to bottom. */
const COL = 120;

export interface RenumberResult {
  project: ProjectFile;
  /** True if the order changed. */
  changed: boolean;
  /** What was written so the machine behaves exactly as before, in words. */
  kept: string[];
  /** Not used any more (steps are never held back): always empty. */
  heldBack: string[];
}

/**
 * Puts the steps in order. flow (default): the "starts when" flow, as flowNumbers numbers them. columns: down each column, top to bottom, then the next column to the
 * right. rows: across each row, left to right, then the next row down. Each subsystem is renumbered on its
 * own (only: the subsystems given). Names and ids are never changed.
 *
 * The list order means something (a step's default start is "the step above is done"; the first step waits for the
 * previous cycle; the last step is the default cycle-complete step and part-complete step), so whatever relied on the
 * old order is written out explicitly and the machine runs exactly as before.
 */
export function renumberSteps(project: ProjectFile, only?: string[], mode: "flow" | "columns" | "rows" = "flow"): RenumberResult {
  const info = cycleInfo(project);
  const steps = project.steps.map((s) => structuredClone(s));
  const name = (s: Step) => `"${s.name ?? s.id}"`;
  const kept: string[] = [];
  const heldBack: string[] = [];
  const out: Step[] = [...steps];
  let changed = false;
  const sim = { ...project.simulation };
  const subsystems = project.subsystems.map((x) => ({ ...x }));
  const anyMarked = steps.some((s) => s.partComplete !== undefined);
  const anyLoaded = steps.some((s) => s.partLoaded !== undefined);

  info.sequences.forEach((seq) => {
    if (only && !only.includes(seq.id)) return;
    const old = seq.indices.map((i) => steps[i]!);
    const placed = old.map((s, k) => ({ s, p: stepPosition(s, k), k }));
    // group boxes into rows (tops within ROW px) or columns (left edges within COL px), in reading order
    const groups: (typeof placed)[] = [];
    const along = mode === "rows" ? (e: (typeof placed)[number]) => e.p.y : (e: (typeof placed)[number]) => e.p.x;
    const across = mode === "rows" ? (e: (typeof placed)[number]) => e.p.x : (e: (typeof placed)[number]) => e.p.y;
    const gap = mode === "rows" ? ROW : COL;
    for (const e of [...placed].sort((a, b) => along(a) - along(b) || across(a) - across(b))) {
      const g = groups[groups.length - 1];
      if (g && along(e) - along(g[0]!) <= gap) g.push(e);
      else groups.push([e]);
    }
    const chart =
      mode === "flow"
        ? flowOrder(project, seq.indices).map((st) => old[seq.indices.indexOf(project.steps.indexOf(st))]!)
        : groups.flatMap((g) => g.sort((a, b) => across(a) - across(b) || a.k - b.k)).map((e) => e.s);
    // the list order no longer decides when steps start (only "starts when" does), so the chart order is used as it is
    const sorted = chart;
    if (sorted.every((s, k) => s === old[k])) return;
    changed = true;

    // ---- keep the behaviour that came from the old order
    const oldFirst = old[0]!;
    const oldLast = old[old.length - 1]!;
    const afterCycle = seq.nextCycleStarts === "afterCycle";
    const gate: Condition = { step: seq.cycleCompleteStep, is: "done", part: "previous" };
    const and = (a: Condition | undefined, b: Condition): Condition => (!a ? b : "all" in a ? { all: [...a.all, b] } : { all: [a, b] });
    old.forEach((s, k) => {
      const newK = sorted.indexOf(s);
      if (k > 0 && !s.startWhen && sorted[newK - 1] !== old[k - 1]) {
        s.startWhen = { step: old[k - 1]!.id, is: "done" };
        kept.push(`${name(s)} starts when ${name(old[k - 1]!)} is done`);
      }
      if (k === 0 && newK > 0 && afterCycle) {
        // the old first step waited for the previous cycle (Start); it still does
        s.startWhen = and(s.startWhen, gate);
        kept.push(`${name(s)} starts when the previous cycle is complete`);
      }
    });
    // the cycle-complete step and the default part steps were "the last step"
    const hasOwnComplete = seq.id ? subsystems.find((x) => x.id === seq.id)?.cycleCompleteStep : sim.cycleCompleteStep;
    if (!hasOwnComplete && sorted[sorted.length - 1] !== oldLast) {
      if (seq.id) subsystems.find((x) => x.id === seq.id)!.cycleCompleteStep = oldLast.id;
      else sim.cycleCompleteStep = oldLast.id;
      kept.push(`the cycle is still complete after ${name(oldLast)}`);
    }
    if (!anyMarked && seq.indices.includes(info.partSteps[0]!.index) && sorted[sorted.length - 1] !== oldLast) {
      oldLast.partComplete = true;
      kept.push(`${name(oldLast)} is marked Part complete (it was the default)`);
    }
    if (!anyLoaded && seq.indices.includes(info.loadSteps[0]!.index) && sorted[0] !== oldFirst) {
      oldFirst.partLoaded = info.loadSteps[0]!.count === 1 ? true : info.loadSteps[0]!.count;
      kept.push(`${name(oldFirst)} is marked Part loaded (it was the default)`);
    }
    seq.indices.forEach((slot, k) => (out[slot] = sorted[k]!));
  });

  return { project: { ...project, steps: out, simulation: sim, subsystems }, changed, kept, heldBack };
}
