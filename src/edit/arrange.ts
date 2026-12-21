import type { ProjectFile, Step } from "../schema/project.js";
import { cycleInfo } from "../engine/cycle.js";
import { callTarget } from "../validateProject.js";
import { flowLevels } from "./flowNumbers.js";

/** Lane width and row height on the step chart, px. */
export const LANE = 250;
export const ROW = 120;
/** Extra drop for a second box in the same lane and row. */
const STACK = 60;

export interface ArrangeResult {
  project: ProjectFile;
  /** Lane titles, left to right, per subsystem arranged. */
  lanes: string[];
}

/** The device a step works on: the first device in its actions, or "" for steps with no actions. */
export function laneOf(step: Step): string {
  const first = step.actions[0];
  return first === undefined ? "" : callTarget(first).block;
}

/**
 * Lays the step boxes out as a swim-lane chart: one column per device (the device its first action uses), and rows
 * that follow the starts-when flow (a step sits one row below the lowest step it waits for). Steps with no actions
 * get the leftmost lane. Lanes go in the order of the device list. Only box positions change: ids, names, order and logic stay as they are.
 * `only`: the subsystems to arrange (all when not given).
 */
export function arrangeSteps(project: ProjectFile, only?: string[]): ArrangeResult {
  const info = cycleInfo(project);
  const pos = new Map<number, { x: number; y: number }>();
  const allLanes: string[] = [];
  for (const seq of info.sequences) {
    if (only && !only.includes(seq.id)) continue;
    const levels = flowLevels(project, seq.indices, info);
    const order = [...seq.indices].sort((a, b) => levels.get(a)! - levels.get(b)! || a - b);
    // lanes in the order of the device list; steps without a device first
    const lanes: string[] = [];
    for (const i of order) {
      const l = laneOf(project.steps[i]!);
      if (!lanes.includes(l)) lanes.push(l);
    }
    const listed = (d: string) => (d === "" ? -1 : project.blocks.findIndex((x) => x.id === d));
    lanes.sort((a, b) => listed(a) - listed(b));
    // rows: a level holding several boxes in one lane grows taller
    const tallest = new Map<number, number>();
    const count = new Map<string, number>();
    for (const i of order) {
      const key = `${levels.get(i)}|${laneOf(project.steps[i]!)}`;
      const k = count.get(key) ?? 0;
      count.set(key, k + 1);
      tallest.set(levels.get(i)!, Math.max(tallest.get(levels.get(i)!) ?? 0, k));
    }
    const top = new Map<number, number>();
    let y = 30;
    for (const level of [...tallest.keys()].sort((a, b) => a - b)) {
      top.set(level, y);
      y += ROW + tallest.get(level)! * STACK;
    }
    count.clear();
    for (const i of order) {
      const lane = laneOf(project.steps[i]!);
      const key = `${levels.get(i)}|${lane}`;
      const k = count.get(key) ?? 0;
      count.set(key, k + 1);
      pos.set(i, { x: 40 + lanes.indexOf(lane) * LANE + k * 16, y: top.get(levels.get(i)!)! + k * STACK });
    }
    allLanes.push(...lanes.map((l) => l || "(no device)"));
  }
  return {
    project: { ...project, steps: project.steps.map((s, i) => (pos.has(i) ? { ...s, layout: pos.get(i)! } : s)) },
    lanes: allLanes,
  };
}
