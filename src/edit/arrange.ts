import type { Condition } from "../schema/condition.js";
import type { ProjectFile, Step } from "../schema/project.js";
import { cycleInfo } from "../engine/cycle.js";
import { callTarget } from "../validateProject.js";
import { flowLevels } from "./flowNumbers.js";
import { type Box, type Line, layoutCost } from "./layout.js";

/** Space between device columns and between rows, px. */
export const GAP_X = 50;
export const GAP_Y = 50;
/** Space inside a column when a box steps aside (two boxes side by side, or a line passing). */
const GAP_IN = 30;

export type Sizes = Map<string, { w: number; h: number }>;

export interface ArrangeResult {
  project: ProjectFile;
  /** Lane titles, left to right, per subsystem arranged. */
  lanes: string[];
  /** Lines that still run through a box (could not be avoided). */
  linesThroughBoxes: number;
}

/** The device a step works on: the first device in its actions, or "" for steps with no actions. */
export function laneOf(step: Step): string {
  const first = step.actions[0];
  return first === undefined ? "" : callTarget(first).block;
}

/** Box size when the chart has not measured it: about what the step box shows. */
export function estimateStepSize(step: Step): { w: number; h: number } {
  const labelled = step.actions.filter((a) => typeof a !== "string" && a.label).length;
  return { w: 220, h: 62 + 20 * step.actions.length + 16 * labelled + (step.name ? 16 : 0) + (step.partLoaded || step.partComplete ? 22 : 0) };
}

/** The lines the step chart draws between steps of one sequence. */
export function stepLines(project: ProjectFile, indices: number[]): Line[] {
  const list = indices.map((i) => project.steps[i]!);
  const ids = new Set(list.map((s) => s.id));
  const out: Line[] = [];
  list.forEach((s, i) => {
    if (!s.startWhen) {
      if (i > 0) out.push({ from: list[i - 1]!.id, to: s.id, kind: "down" });
      return;
    }
    const visit = (c: Condition) => {
      if ("all" in c) return c.all.forEach(visit);
      if ("any" in c) return c.any.forEach(visit);
      if ("not" in c) return visit(c.not);
      const from = "step" in c ? c.step : "afterStep" in c ? c.afterStep : undefined;
      if (!from || !ids.has(from)) return;
      out.push({ from, to: s.id, kind: "part" in c && c.part === "previous" ? "side" : "down" });
    };
    visit(s.startWhen);
  });
  return out;
}

/**
 * Lays the step boxes out as a swim-lane chart: one column per device (the device of its first action, in device
 * list order; steps without one on the left), rows following the starts-when flow. Boxes never overlap: rows and
 * columns take the real size of the boxes (`sizes`, as measured on the chart; estimated otherwise). Where a line would
 * run through a box, the box (or the line's end) steps aside into a second place in its column, if that removes
 * crossings, or moves one row down (still below everything it waits for). Only box positions change. `only`: the subsystems to arrange (all when not given).
 */
export function arrangeSteps(project: ProjectFile, only?: string[], sizes?: Sizes): ArrangeResult {
  const info = cycleInfo(project);
  const pos = new Map<number, { x: number; y: number }>();
  const allLanes: string[] = [];
  let leftHits = 0;
  for (const seq of info.sequences) {
    if (only && !only.includes(seq.id)) continue;
    const levels = flowLevels(project, seq.indices, info);
    const order = [...seq.indices].sort((a, b) => levels.get(a)! - levels.get(b)! || a - b);
    const id = (i: number) => project.steps[i]!.id;
    const size = (i: number) => sizes?.get(id(i)) ?? estimateStepSize(project.steps[i]!);
    const lanes: string[] = [];
    for (const i of order) {
      const l = laneOf(project.steps[i]!);
      if (!lanes.includes(l)) lanes.push(l);
    }
    const listed = (d: string) => (d === "" ? -1 : project.blocks.findIndex((x) => x.id === d));
    lanes.sort((a, b) => listed(a) - listed(b));
    const listOrder = [...lanes];
    const laneOfIx = new Map(order.map((i) => [i, laneOf(project.steps[i]!)]));
    const laneIx = new Map<number, number>();
    const laneW: number[] = [];
    const indexLanes = () => {
      for (const i of order) laneIx.set(i, lanes.indexOf(laneOfIx.get(i)!));
      laneW.splice(0, laneW.length, ...lanes.map((_, l) => Math.max(...order.filter((i) => laneIx.get(i) === l).map((i) => size(i).w))));
    };
    indexLanes();
    const lines = stepLines(project, seq.indices);
    // side[i]: the box sits in the second place of its column (to the right); lower[i]: one row further down
    const side = new Map<number, 0 | 1>(order.map((i) => [i, 0]));
    const lower = new Map<number, 0 | 1>(order.map((i) => [i, 0]));
    const ixOf = new Map(order.map((i) => [id(i), i]));
    const preds = new Map<number, number[]>(order.map((i) => [i, []]));
    for (const l of lines) if (l.kind === "down" && ixOf.has(l.from)) preds.get(ixOf.get(l.to)!)!.push(ixOf.get(l.from)!);
    /** rows after moving boxes down: a box stays below every box it waits for */
    const rowsNow = () => {
      const lv = new Map<number, number>();
      for (const i of order) lv.set(i, Math.max(levels.get(i)! + lower.get(i)!, ...preds.get(i)!.map((p) => (lv.get(p) ?? levels.get(p)!) + 1)));
      return lv;
    };

    const place = (): Map<string, Box> => {
      // columns: wider where a box sits in the second place
      const twoWide = lanes.map((_, l) => order.some((i) => laneIx.get(i) === l && side.get(i) === 1));
      const laneX: number[] = [];
      let x = 40;
      lanes.forEach((_, l) => {
        laneX.push(x);
        x += laneW[l]! + (twoWide[l] ? GAP_IN + laneW[l]! : 0) + GAP_X;
      });
      // rows: each level as tall as its tallest stack of boxes (boxes of one column and place stack downwards)
      const boxes = new Map<string, Box>();
      let y = 30;
      const byLevel = new Map<number, number[]>();
      const lv = rowsNow();
      for (const i of order) byLevel.set(lv.get(i)!, [...(byLevel.get(lv.get(i)!) ?? []), i]);
      for (const level of [...byLevel.keys()].sort((a, b) => a - b)) {
        const stack = new Map<string, number>();
        let tallest = 0;
        for (const i of byLevel.get(level)!) {
          const key = `${laneIx.get(i)}|${side.get(i)}`;
          const top = stack.get(key) ?? 0;
          const { w, h } = size(i);
          const l = laneIx.get(i)!;
          boxes.set(id(i), { x: laneX[l]! + side.get(i)! * (laneW[l]! + GAP_IN), y: y + top, w, h });
          stack.set(key, top + h + GAP_Y / 2);
          tallest = Math.max(tallest, top + h);
        }
        y += tallest + GAP_Y;
      }
      return boxes;
    };
    const score = () => {
      const boxes = place();
      const c = layoutCost(boxes, lines);
      const wide = [...side.values()].filter((v) => v === 1).length;
      const down = [...lower.values()].filter((v) => v === 1).length;
      // columns out of device-list order cost a little, so they move only to take lines out of boxes
      let moved = 0;
      lanes.forEach((l, k) => (moved += Math.abs(listOrder.indexOf(l) - k)));
      return { boxes, hits: c.hits, value: c.hits * 1000 + c.length * 0.05 + wide * 60 + down * 80 + moved * 150 };
    };
    // two boxes of one column in one row: the second goes beside the first, not under it
    const seen = new Set<string>();
    for (const i of order) {
      const key = `${levels.get(i)}|${laneIx.get(i)}`;
      if (seen.has(key)) side.set(i, 1);
      seen.add(key);
    }
    let best = score();
    // step aside where that takes lines out of boxes (a few passes; each keeps only what helps)
    for (let pass = 0; pass < 6; pass++) {
      let better = false;
      for (const i of order) {
        for (const m of [side, lower]) {
          m.set(i, m.get(i) === 1 ? 0 : 1);
          const s = score();
          if (s.value < best.value - 1e-6) {
            best = s;
            better = true;
          } else m.set(i, m.get(i) === 1 ? 0 : 1);
        }
      }
      // swap neighbouring columns (the no-device column stays first)
      for (let k = 0; k + 1 < lanes.length; k++) {
        if (lanes[k] === "" || lanes[k + 1] === "") continue;
        [lanes[k], lanes[k + 1]] = [lanes[k + 1]!, lanes[k]!];
        indexLanes();
        const s = score();
        if (s.value < best.value - 1e-6) {
          best = s;
          better = true;
        } else {
          [lanes[k], lanes[k + 1]] = [lanes[k + 1]!, lanes[k]!];
          indexLanes();
        }
      }
      if (!better) break;
    }
    for (const i of order) {
      const b = best.boxes.get(id(i))!;
      pos.set(i, { x: Math.round(b.x), y: Math.round(b.y) });
    }
    leftHits += best.hits;
    allLanes.push(...lanes.map((l) => l || "(no device)"));
  }
  return {
    project: { ...project, steps: project.steps.map((s, i) => (pos.has(i) ? { ...s, layout: pos.get(i)! } : s)) },
    lanes: allLanes,
    linesThroughBoxes: leftHits,
  };
}

// ------------------------------------------------------------------ device diagram

export interface DiagramNode {
  id: string;
  w: number;
  h: number;
}

/**
 * Lays out the device diagram: boxes joined by interlock, signal and rule lines in columns left to right (a box to
 * the right of everything it reads), ordered to keep lines short and out of other boxes; boxes with no lines in a
 * grid under them, in device-list order. Boxes never overlap. Returns the top-left corner of every box.
 */
export function arrangeDiagram(nodes: DiagramNode[], edges: { from: string; to: string }[]): { pos: Map<string, { x: number; y: number }>; linesThroughBoxes: number } {
  const ids = new Set(nodes.map((n) => n.id));
  const es = edges.filter((e) => ids.has(e.from) && ids.has(e.to) && e.from !== e.to);
  const size = new Map(nodes.map((n) => [n.id, n]));
  const linked = new Set(es.flatMap((e) => [e.from, e.to]));
  const connected = nodes.filter((n) => linked.has(n.id)).map((n) => n.id);
  const loose = nodes.filter((n) => !linked.has(n.id)).map((n) => n.id);
  // columns: longest path from the boxes nothing points to (loops broken where met)
  const ins = new Map<string, string[]>(connected.map((id) => [id, []]));
  for (const e of es) ins.get(e.to)!.push(e.from);
  const col = new Map<string, number>();
  const busy = new Set<string>();
  const depth = (id: string): number => {
    if (col.has(id)) return col.get(id)!;
    if (busy.has(id)) return 0;
    busy.add(id);
    const d = Math.max(0, ...ins.get(id)!.map((p) => depth(p) + 1));
    busy.delete(id);
    col.set(id, d);
    return d;
  };
  connected.forEach(depth);
  const nCols = connected.length ? Math.max(...col.values()) + 1 : 0;
  const cols: string[][] = Array.from({ length: nCols }, () => [] as string[]);
  for (const id of connected) cols[col.get(id)!]!.push(id);
  // a loop can leave a column empty: close it up
  for (let k = cols.length - 1; k >= 0; k--) if (!cols[k]!.length) cols.splice(k, 1);
  const colW = cols.map((c) => Math.max(...c.map((id) => size.get(id)!.w)));
  const GX = 110;
  const GY = 40;
  const lines: Line[] = es.map((e) => ({ ...e, kind: "right" as const }));
  // extra space above a box (0, 1 or 2 steps of 90 px), to let a line pass between boxes of a column
  const gapAbove = new Map<string, number>(connected.map((id) => [id, 0]));
  const place = (): Map<string, Box> => {
    const boxes = new Map<string, Box>();
    let x = 40;
    cols.forEach((c, k) => {
      let y = 40;
      for (const id of c) {
        y += gapAbove.get(id)! * 90;
        const s = size.get(id)!;
        boxes.set(id, { x, y, w: s.w, h: s.h });
        y += s.h + GY;
      }
      x += colW[k]! + GX;
    });
    return boxes;
  };
  // order inside columns: next to what they are joined to (a few sweeps), then swaps that take lines out of boxes
  const centre = (b: Box) => b.y + b.h / 2;
  for (let sweep = 0; sweep < 4; sweep++) {
    const boxes = place();
    for (const c of cols) {
      const bary = new Map(
        c.map((id) => {
          const nb = es.filter((e) => e.to === id || e.from === id).map((e) => boxes.get(e.to === id ? e.from : e.to)!);
          return [id, nb.length ? nb.reduce((s, b) => s + centre(b), 0) / nb.length : centre(boxes.get(id)!)];
        }),
      );
      c.sort((a, b) => bary.get(a)! - bary.get(b)!);
    }
  }
  const score = () => {
    const boxes = place();
    const c = layoutCost(boxes, lines);
    const gaps = [...gapAbove.values()].reduce((a, b) => a + b, 0);
    return { boxes, hits: c.hits, value: c.hits * 1000 + c.length * 0.05 + gaps * 40 };
  };
  let best = score();
  for (let pass = 0; pass < 6; pass++) {
    let better = false;
    for (const c of cols)
      for (let k = 0; k + 1 < c.length; k++) {
        [c[k], c[k + 1]] = [c[k + 1]!, c[k]!];
        const s = score();
        if (s.value < best.value - 1e-6) {
          best = s;
          better = true;
        } else [c[k], c[k + 1]] = [c[k + 1]!, c[k]!];
      }
    for (const id of connected)
      for (const g of [0, 1, 2]) {
        const was = gapAbove.get(id)!;
        if (g === was) continue;
        gapAbove.set(id, g);
        const s = score();
        if (s.value < best.value - 1e-6) {
          best = s;
          better = true;
        } else gapAbove.set(id, was);
      }
    if (!better) break;
  }
  const pos = new Map<string, { x: number; y: number }>();
  for (const [id, b] of best.boxes) pos.set(id, { x: Math.round(b.x), y: Math.round(b.y) });
  // boxes with no lines: a grid under the rest
  let top = Math.max(0, ...[...best.boxes.values()].map((b) => b.y + b.h)) + (connected.length ? 80 : 40);
  const perRow = Math.max(2, Math.min(6, Math.ceil(Math.sqrt(loose.length * 1.5))));
  for (let r = 0; r * perRow < loose.length; r++) {
    const row = loose.slice(r * perRow, (r + 1) * perRow);
    let x = 40;
    for (const id of row) {
      pos.set(id, { x, y: top });
      x += size.get(id)!.w + 60;
    }
    top += Math.max(...row.map((id) => size.get(id)!.h)) + GY;
  }
  return { pos, linesThroughBoxes: best.hits };
}
