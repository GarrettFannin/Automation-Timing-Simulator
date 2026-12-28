import type { Condition } from "../schema/condition.js";
import type { ProjectFile, Step } from "../schema/project.js";
import { cycleInfo } from "../engine/cycle.js";
import { callTarget } from "../validateProject.js";
import { flowLevels } from "./flowNumbers.js";
import type { Box, Line } from "./layout.js";
import { bundledRuns, overlappingRuns, routeAll, routeHits } from "./route.js";

/**
 * How a step chart layout looks with its lines drawn as the chart draws them (square, in the gaps): lines through
 * boxes they do not join, lines lying on top of each other, and total line length.
 */
export function stepLayoutCost(
  boxes: Map<string, Box>,
  lines: Line[],
): { hits: number; overlaps: number; bundles: number; length: number } {
  const rl = lines.map((l) => ({
    key: `${l.from}>${l.to}`,
    from: l.from,
    to: l.to,
    kind: l.kind === "side" ? ("side" as const) : l.kind === "right" ? ("across" as const) : ("down" as const),
  }));
  const routes = routeAll(rl, boxes);
  let hits = 0;
  let length = 0;
  for (const l of rl) {
    const pts = routes.get(l.key);
    if (!pts) continue;
    const others = [...boxes].filter(([id]) => id !== l.from && id !== l.to).map(([, b]) => b);
    hits += routeHits(pts, others);
    for (let k = 1; k < pts.length; k++) length += Math.abs(pts[k]!.x - pts[k - 1]!.x) + Math.abs(pts[k]!.y - pts[k - 1]!.y);
  }
  const all = [...routes.values()];
  return { hits, overlaps: overlappingRuns(all), bundles: bundledRuns(all), length };
}

/** Space between device columns and between rows, px. */
export const GAP_X = 44;
/** A wider space between two columns, used only where it takes lines out of boxes. */
const GAP_X_WIDE = 50;
/** A column holds at least this many boxes (unless the subsystem has fewer). */
export const MIN_COLUMN = 5;
export const GAP_Y = 50;
/** Space inside a column when a box steps aside (two boxes side by side, or a line passing). */
const GAP_IN = 20;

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
  // header (number, title) + one line per action (or the gate line), each on one line since 00.22.06
  const lines = Math.max(1, step.actions.length) + (step.name ? 1 : 0);
  const banners = (step.partLoaded ? 1 : 0) + (step.partComplete ? 1 : 0) + (step.takesFrom ? 1 : 0) + (step.putsInto ? 1 : 0);
  return { w: 220, h: 40 + 18 * lines + 20 * banners };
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
      out.push({
        from,
        to: s.id,
        kind: "part" in c && c.part === "previous" ? "side" : "down",
      });
    };
    visit(s.startWhen);
  });
  return out;
}

/**
 * Lays the step boxes out as a swim-lane chart: one column per device (the device of its first action, in device
 * list order; steps without one on the left), rows following the starts-when flow. Boxes never overlap: rows and
 * columns take the real size of the boxes (`sizes`, as measured on the chart; estimated otherwise). Where a line would
 * run through a box, the box moves one row down (still below everything it waits for). Only box positions change. `only`: the subsystems to arrange (all when not given).
 */
export function arrangeSteps(project: ProjectFile, only?: string[], sizes?: Sizes): ArrangeResult {
  const info = cycleInfo(project);
  const pos = new Map<number, { x: number; y: number }>();
  const allLanes: string[] = [];
  let leftHits = 0;
  for (const seq of info.sequences) {
    if (only && !only.includes(seq.id)) continue;
    const levels = flowLevels(project, seq.indices, info);
    // the search can stop in a poor spot: start it three ways and keep the best
    const attempt = (variant: 0 | 1 | 2, seed: number, mergeSmall: boolean) => {
      const order = [...seq.indices].sort((a, b) => levels.get(a)! - levels.get(b)! || a - b);
      const id = (i: number) => project.steps[i]!.id;
      const size = (i: number) => sizes?.get(id(i)) ?? estimateStepSize(project.steps[i]!);
      const lines = stepLines(project, seq.indices);
      // ---- columns: a device's steps share a column; two devices share one when their steps are in different rows
      //      and that does not put lines behind boxes (decided by the optimiser below)
      const listed = (d: string) => project.blocks.findIndex((x) => x.id === d);
      const devices = [...new Set(order.map((i) => laneOf(project.steps[i]!)).filter((d) => d))].sort((a, b) => listed(a) - listed(b));
      const rowsOf = (is: number[]) => new Set(is.map((i) => levels.get(i)!));
      const stepsOfDevice = new Map(devices.map((d) => [d, order.filter((i) => laneOf(project.steps[i]!) === d)]));
      const ixById = new Map(order.map((i) => [id(i), i]));
      const linked = (a: number[], b: number[]) => {
        const A = new Set(a.map(id));
        const B = new Set(b.map(id));
        return lines.filter((l) => (A.has(l.from) && B.has(l.to)) || (B.has(l.from) && A.has(l.to))).length;
      };
      const groups: { names: string[]; steps: number[]; rows: Set<number> }[] = [];
      const join = (name: string, steps: number[], prefer?: number) => {
        const rows = rowsOf(steps);
        const free = groups.map((g, k) => ({ g, k })).filter(({ g }) => ![...rows].some((r) => g.rows.has(r)));
        // a column it is joined to by lines first, then the nearest one before it
        free.sort(
          (a, b) => (b.k === prefer ? 1 : 0) - (a.k === prefer ? 1 : 0) || linked(b.g.steps, steps) - linked(a.g.steps, steps) || b.k - a.k,
        );
        const g = free[0]?.g;
        if (g) {
          if (name && !g.names.includes(name)) g.names.push(name);
          g.steps.push(...steps);
          rows.forEach((r) => g.rows.add(r));
        } else groups.push({ names: name ? [name] : [], steps: [...steps], rows });
      };
      // each device starts in a column of its own; the optimiser below joins columns where that keeps lines clear
      if (variant === 2) for (const d of devices) join(d, stepsOfDevice.get(d)!);
      else
        for (const d of devices)
          groups.push({
            names: [d],
            steps: [...stepsOfDevice.get(d)!],
            rows: rowsOf(stepsOfDevice.get(d)!),
          });
      // steps with no device (timed gates): into the column of the step they wait for, if that row is free there
      for (const i of order) {
        if (laneOf(project.steps[i]!)) continue;
        const src = lines.find((l) => l.to === id(i) && l.kind === "down")?.from;
        const prefer = src !== undefined ? groups.findIndex((g) => g.steps.includes(ixById.get(src)!)) : undefined;
        join("", [i], prefer !== undefined && prefer >= 0 ? prefer : undefined);
      }
      // (one start of the search) no column with fewer than MIN_COLUMN boxes: the smallest joins a neighbour (the one
      // it clashes with least in rows, then the one it has most lines with). Boxes of both in one row sit one above
      // the other. The other starts keep short columns; the score decides which looks better.
      while (mergeSmall && groups.length > 1) {
        const small = groups.map((g, k) => ({ g, k })).filter(({ g }) => g.steps.length < MIN_COLUMN);
        if (!small.length) break;
        const { g, k } = small.sort((a, b) => a.g.steps.length - b.g.steps.length || a.k - b.k)[0]!;
        const clash = (h: (typeof groups)[number]) => [...g.rows].filter((r) => h.rows.has(r)).length;
        const near = [k - 1, k + 1].filter((n) => n >= 0 && n < groups.length).map((n) => groups[n]!);
        near.sort((a, b) => clash(a) - clash(b) || linked(b.steps, g.steps) - linked(a.steps, g.steps));
        const into = near[0]!;
        into.names.push(...g.names.filter((n) => !into.names.includes(n)));
        into.steps.push(...g.steps);
        g.rows.forEach((r) => into.rows.add(r));
        groups.splice(k, 1);
      }
      const label = (g: (typeof groups)[number]) => [...g.names].sort((x, y) => listed(x) - listed(y)).join(" / ") || "(no device)";
      const lanes = groups.map(label);
      /** where a column's first device is in the device list (no-device columns: before all) */
      const rank = (lane: string) => Math.min(...lane.split(" / ").map((n) => (devices.includes(n) ? listed(n) : -1)));
      const laneOfIx = new Map<number, string>();
      groups.forEach((g) => g.steps.forEach((i) => laneOfIx.set(i, label(g))));
      const laneIx = new Map<number, number>();
      const laneW: number[] = [];
      const indexLanes = () => {
        for (const i of order) laneIx.set(i, lanes.indexOf(laneOfIx.get(i)!));
        laneW.splice(0, laneW.length, ...lanes.map((_, l) => Math.max(...order.filter((i) => laneIx.get(i) === l).map((i) => size(i).w))));
      };
      indexLanes();
      // side[i]: the box sits in the second place of its column (to the right); lower[i]: one row further down
      const side = new Map<number, 0 | 1>(order.map((i) => [i, 0]));
      const lower = new Map<number, 0 | 1>(order.map((i) => [i, 0]));
      /** columns with a wider space to their right */
      const wideAfter = new Set<string>(variant === 1 ? lanes : []);
      const ixOf = new Map(order.map((i) => [id(i), i]));
      const preds = new Map<number, number[]>(order.map((i) => [i, []]));
      for (const l of lines) if (l.kind === "down" && ixOf.has(l.from)) preds.get(ixOf.get(l.to)!)!.push(ixOf.get(l.from)!);
      /** rows after moving boxes down: a box stays below every box it waits for */
      const rowsNow = () => {
        const lv = new Map<number, number>();
        for (const i of order)
          lv.set(i, Math.max(levels.get(i)! + lower.get(i)!, ...preds.get(i)!.map((p) => (lv.get(p) ?? levels.get(p)!) + 1)));
        return lv;
      };

      const place = (): Map<string, Box> => {
        // columns: wider where a box sits in the second place
        const twoWide = lanes.map((_, l) => order.some((i) => laneIx.get(i) === l && side.get(i) === 1));
        const laneX: number[] = [];
        let x = 40;
        lanes.forEach((_, l) => {
          laneX.push(x);
          x += laneW[l]! + (twoWide[l] ? GAP_IN + laneW[l]! : 0) + (wideAfter.has(lanes[l]!) ? GAP_X_WIDE : GAP_X);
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
            boxes.set(id(i), {
              x: laneX[l]! + side.get(i)! * (laneW[l]! + GAP_IN),
              y: y + top,
              w,
              h,
            });
            stack.set(key, top + h + GAP_Y / 2);
            tallest = Math.max(tallest, top + h);
          }
          y += tallest + GAP_Y;
        }
        return boxes;
      };
      const score = () => {
        const boxes = place();
        const c = stepLayoutCost(boxes, lines);
        const wide = [...side.values()].filter((v) => v === 1).length;
        const down = [...lower.values()].filter((v) => v === 1).length;
        // columns out of device-list order cost a little, so they move only to take lines out of boxes
        let moved = 0;
        for (let a = 0; a < lanes.length; a++) for (let b = a + 1; b < lanes.length; b++) if (rank(lanes[a]!) > rank(lanes[b]!)) moved++;
        let width = 0;
        let height = 0;
        for (const b of boxes.values()) ((width = Math.max(width, b.x + b.w)), (height = Math.max(height, b.y + b.h)));
        // width costs a little; width beyond what a chart of this height needs costs more (a tall chart may spread)
        const widthCost = width * 0.6 + Math.max(0, width - height * 0.8);
        // a column with fewer than MIN_COLUMN boxes costs something: kept only where it takes lines off each other
        const count = new Map<number, number>();
        for (const i of order) count.set(laneIx.get(i)!, (count.get(laneIx.get(i)!) ?? 0) + 1);
        const short = order.length >= 2 * MIN_COLUMN ? [...count.values()].filter((n) => n < MIN_COLUMN).length : 0;
        return {
          boxes,
          hits: c.hits,
          value:
            c.hits * 1000 +
            c.overlaps * 250 +
            c.bundles * 60 +
            c.length * 0.05 +
            wide * 60 +
            down * 80 +
            moved * 150 +
            widthCost +
            short * 150,
        };
      };
      // two boxes of one column in one row sit one above the other. (Placing a box beside its column, in a second
      // place, is no longer tried: those half-columns looked like extra columns.)
      let best = score();
      // step aside where that takes lines out of boxes (a few passes; each keeps only what helps)
      for (let pass = 0; pass < 6; pass++) {
        let better = false;
        // each start tries the boxes in its own order (seeded, so Arrange gives the same result every time)
        let r = seed * 9973 + pass * 7919 + 1;
        const rnd = () => (r = (r * 48271) % 2147483647) / 2147483647;
        const visit = seed ? [...order].sort(() => rnd() - 0.5) : order;
        for (const i of visit) {
          for (const m of [lower]) {
            m.set(i, m.get(i) === 1 ? 0 : 1);
            const s = score();
            if (s.value < best.value - 1e-6) {
              best = s;
              better = true;
            } else m.set(i, m.get(i) === 1 ? 0 : 1);
          }
        }
        // join neighbouring columns whose boxes are in different rows (fewer, narrower columns)
        for (let k = 0; k + 1 < lanes.length; k++) {
          const a = lanes[k]!;
          const b = lanes[k + 1]!;
          const lv = rowsNow();
          const rowsA = new Set(order.filter((i) => laneOfIx.get(i) === a).map((i) => lv.get(i)!));
          if (order.some((i) => laneOfIx.get(i) === b && rowsA.has(lv.get(i)!))) continue;
          const joined =
            [...new Set([...a.split(" / "), ...b.split(" / ")])].filter((n) => n !== "(no device)").join(" / ") || "(no device)";
          const was = new Map(laneOfIx);
          for (const i of order) if (laneOfIx.get(i) === a || laneOfIx.get(i) === b) laneOfIx.set(i, joined);
          lanes.splice(k, 2, joined);
          indexLanes();
          const s = score();
          if (s.value < best.value - 1e-6) {
            best = s;
            better = true;
          } else {
            for (const [i, l] of was) laneOfIx.set(i, l);
            lanes.splice(k, 1, a, b);
            indexLanes();
          }
        }
        // a wider space after a column, where lines between columns would clip the box under their start
        for (const l of [...lanes]) {
          if (wideAfter.has(l)) wideAfter.delete(l);
          else wideAfter.add(l);
          const s = score();
          if (s.value < best.value - 1e-6) {
            best = s;
            better = true;
          } else if (wideAfter.has(l)) wideAfter.delete(l);
          else wideAfter.add(l);
        }
        // swap neighbouring columns
        for (let k = 0; k + 1 < lanes.length; k++) {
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
      return { best, lanes: [...lanes], order };
    };
    // small charts can afford more starts
    const starts = seq.indices.length > 40 ? 1 : 3;
    // (big charts: two of the three ways, to keep Arrange quick)
    const ways = seq.indices.length > 40 ? ([0, 2] as const) : ([0, 1, 2] as const);
    const tries = ways.flatMap((v) => Array.from({ length: starts }, (_, k) => [attempt(v, k, true), attempt(v, k, false)]).flat());
    // compare all on the same terms as the search
    const fair = (t: (typeof tries)[number]) => t.best.value;
    const won = tries.reduce((a, b) => (fair(b) < fair(a) ? b : a));
    for (const i of won.order) {
      const b = won.best.boxes.get(project.steps[i]!.id)!;
      pos.set(i, { x: Math.round(b.x), y: Math.round(b.y) });
    }
    leftHits += won.best.hits;
    allLanes.push(...won.lanes);
  }
  return {
    project: {
      ...project,
      steps: project.steps.map((s, i) => (pos.has(i) ? { ...s, layout: pos.get(i)! } : s)),
    },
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
export function arrangeDiagram(
  nodes: DiagramNode[],
  edges: { from: string; to: string }[],
): { pos: Map<string, { x: number; y: number }>; linesThroughBoxes: number } {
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
  const GX = 70;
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
    // lines as the diagram draws them: square, in the gaps
    const c = stepLayoutCost(boxes, lines);
    const gaps = [...gapAbove.values()].reduce((a, b) => a + b, 0);
    return {
      boxes,
      hits: c.hits,
      value: c.hits * 1000 + c.overlaps * 250 + c.bundles * 60 + c.length * 0.05 + gaps * 40,
    };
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
      x += size.get(id)!.w + 30;
    }
    top += Math.max(...row.map((id) => size.get(id)!.h)) + GY;
  }
  return { pos, linesThroughBoxes: best.hits };
}
