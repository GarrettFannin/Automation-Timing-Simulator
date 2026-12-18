import type { Condition } from "../schema/condition.js";
import type { ProjectFile, Step } from "../schema/project.js";
import { cycleInfo, effectiveStart } from "../engine/cycle.js";

/** Where a step box sits on the step chart (the editor's default when it has never been moved). */
export const stepPosition = (s: Step, indexInChart: number) => s.layout ?? { x: 40, y: 30 + indexInChart * 130 };

/**
 * The steps of the same sequence that a step must wait for in the same cycle, as the machine is now: the step and
 * moment tests joined by AND in its start condition (with its default "the step above"), and the steps that call
 * the actions whose moments it waits for.
 */
function waitsFor(project: ProjectFile, info: ReturnType<typeof cycleInfo>, st: Step, seqSteps: Step[]): Set<Step> {
  const index = project.steps.findIndex((x) => x.id === st.id);
  const cond = effectiveStart(project, index, info);
  const out = new Set<Step>();
  const byId = new Map(seqSteps.map((x) => [x.id, x]));
  const visit = (c: Condition | undefined) => {
    if (!c) return;
    if ("all" in c) return c.all.forEach(visit);
    if ("any" in c || "not" in c || "signal" in c) return;
    if ("part" in c && c.part === "previous") return;
    if ("step" in c) {
      const d = byId.get(c.step);
      if (d && d !== st && c.is !== "not_started") out.add(d);
    } else if ("afterStep" in c) {
      const d = byId.get(c.afterStep);
      if (d && d !== st) out.add(d);
    } else if ("after" in c) {
      const [block, action] = c.after.split(".");
      const callers = seqSteps.filter((x) => x !== st && x.actions.some((a) => (typeof a === "string" ? a : a.do) === `${block}.${action}`));
      if (callers.length === 1) out.add(callers[0]!);
    }
  };
  visit(cond);
  return out;
}

/** Boxes whose tops are this close (px) count as one row, read left to right. */
const ROW = 40;

export interface RenumberResult {
  project: ProjectFile;
  /** True if the order changed. */
  changed: boolean;
  /** What was written so the machine behaves exactly as before, in words. */
  kept: string[];
  /** Steps kept below a step they wait for, although the chart has them higher ("Step A" after "Step B"). */
  heldBack: string[];
}

/**
 * Puts the steps in chart order: top to bottom, and left to right within a row. Each subsystem is renumbered on its
 * own (only: the subsystems given). Names and ids are never changed.
 *
 * The list order means something (a step's default start is "the step above is done"; the first step waits for the
 * previous cycle; the last step is the default cycle-complete step and part-complete step), so whatever relied on the
 * old order is written out explicitly and the machine runs exactly as before.
 */
export function renumberSteps(project: ProjectFile, only?: string[]): RenumberResult {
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
    const order = old
      .map((s, k) => ({ s, p: stepPosition(s, k), k }))
      .sort((a, b) => a.p.y - b.p.y || a.p.x - b.p.x);
    // rows: a box starts a new row when its top is more than ROW below the row's first box
    const rows: (typeof order)[] = [];
    for (const e of order) {
      const row = rows[rows.length - 1];
      if (row && e.p.y - row[0]!.p.y <= ROW) row.push(e);
      else rows.push([e]);
    }
    const chart = rows.flatMap((r) => r.sort((a, b) => a.p.x - b.p.x || a.k - b.k)).map((e) => e.s);
    // A step can never come before a step it waits for in the same cycle (the cycle would deadlock), so the chart
    // order is followed as far as those waits allow: always take the highest-placed step whose waits come before it.
    const rank = new Map(chart.map((st, k) => [st, k]));
    const deps = new Map(old.map((st) => [st, waitsFor(project, info, st, old)]));
    const sorted: Step[] = [];
    const left = new Set(old);
    while (left.size) {
      const ready = [...left].filter((st) => [...deps.get(st)!].every((d) => !left.has(d)));
      // waits in a loop (a deadlock the checks report): keep the rest in their old order
      const next = ready.length ? ready.sort((a, b) => rank.get(a)! - rank.get(b)!)[0]! : old.find((st) => left.has(st))!;
      sorted.push(next);
      left.delete(next);
    }
    chart.forEach((st, k) => {
      if (sorted[k] !== st && sorted.indexOf(st) > k) {
        const blocker = [...deps.get(st)!].find((d) => sorted.indexOf(d) >= k);
        if (blocker) heldBack.push(`${name(st)} stays after ${name(blocker)}, which it waits for`);
      }
    });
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
