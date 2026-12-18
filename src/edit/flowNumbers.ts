import type { Condition } from "../schema/condition.js";
import type { ProjectFile, Step } from "../schema/project.js";
import { cycleInfo, effectiveStart } from "../engine/cycle.js";
import { stepPosition } from "./renumber.js";

/**
 * Step numbers that follow the "starts when" flow. A step's number is how far down the flow it is: 1 for the steps
 * that start a cycle, otherwise one more than the highest-numbered step it waits for in the same cycle. Steps with the
 * same number can run side by side; they are told apart as 3_1, 3_2... from left to right on the chart.
 * Each subsystem is numbered on its own. Nothing in the file changes: these are display numbers.
 */
export function flowNumbers(project: ProjectFile): Map<string, string> {
  const info = cycleInfo(project);
  const out = new Map<string, string>();
  for (const seq of info.sequences) {
    const levels = flowLevels(project, seq.indices, info);
    const byLevel = new Map<number, number[]>();
    seq.indices.forEach((i) => byLevel.set(levels.get(i)!, [...(byLevel.get(levels.get(i)!) ?? []), i]));
    const pos = (i: number) => stepPosition(project.steps[i]!, seq.indices.indexOf(i));
    for (const [level, list] of byLevel) {
      list.sort((a, b) => pos(a).x - pos(b).x || pos(a).y - pos(b).y || a - b);
      list.forEach((i, k) => out.set(project.steps[i]!.id, list.length > 1 ? `${level}_${k + 1}` : String(level)));
    }
  }
  return out;
}

/** Each step's depth in the flow (see flowNumbers), by global step index. */
export function flowLevels(project: ProjectFile, indices: number[], info = cycleInfo(project)): Map<number, number> {
  const steps = project.steps;
  const ids = new Map(indices.map((i) => [steps[i]!.id, i]));
  const callers = (call: string) => indices.filter((i) => steps[i]!.actions.some((a) => (typeof a === "string" ? a : a.do) === call));
  const deps = new Map<number, Set<number>>();
  for (const i of indices) {
    const d = new Set<number>();
    const visit = (c: Condition) => {
      if ("all" in c) return c.all.forEach(visit);
      if ("any" in c) return c.any.forEach(visit);
      if ("not" in c) return visit(c.not);
      if ("part" in c && c.part === "previous") return;
      const ref = "step" in c ? c.step : "afterStep" in c ? c.afterStep : undefined;
      if (ref !== undefined) {
        const j = ids.get(ref);
        if (j !== undefined && j !== i) d.add(j);
      } else if ("after" in c) {
        const [block, action] = c.after.split(".");
        const who = callers(`${block}.${action}`).filter((j) => j !== i);
        if (who.length === 1) d.add(who[0]!);
      }
    };
    const cond = effectiveStart(project, i, info);
    if (cond) visit(cond);
    deps.set(i, d);
  }
  const level = new Map<number, number>();
  const visiting = new Set<number>();
  const depth = (i: number): number => {
    const known = level.get(i);
    if (known !== undefined) return known;
    if (visiting.has(i)) return 0; // a loop of waits (the checks report it): do not follow it round
    visiting.add(i);
    let l = 1;
    for (const j of deps.get(i)!) l = Math.max(l, depth(j) + 1);
    visiting.delete(i);
    level.set(i, l);
    return l;
  };
  for (const i of indices) depth(i);
  return level;
}

/** The steps of one sequence in flow order: by flow number, then left to right on the chart. */
export function flowOrder(project: ProjectFile, indices: number[]): Step[] {
  const levels = flowLevels(project, indices);
  const pos = (i: number) => stepPosition(project.steps[i]!, indices.indexOf(i));
  return [...indices].sort((a, b) => levels.get(a)! - levels.get(b)! || pos(a).x - pos(b).x || pos(a).y - pos(b).y || a - b).map((i) => project.steps[i]!);
}
