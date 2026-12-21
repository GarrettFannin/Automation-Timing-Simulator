/**
 * Geometry for "Arrange": boxes that must not overlap, and the lines between them, drawn the way the diagrams draw
 * them (React Flow curves). Used to count how many boxes a line runs through, so a layout can avoid it.
 */

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export type Pt = { x: number; y: number };

/** A line as the diagram draws it, from one box to another. */
export interface Line {
  from: string;
  to: string;
  /** down: bottom of from to top of to (step chart); right: right of from to left of to (device diagram);
   *  side: right of from to right of to (step chart, previous-cycle lines) */
  kind: "down" | "right" | "side";
}

const cubic = (p0: Pt, c0: Pt, c1: Pt, p1: Pt, n = 20): Pt[] => {
  const out: Pt[] = [];
  for (let k = 0; k <= n; k++) {
    const t = k / n;
    const a = (1 - t) ** 3;
    const b = 3 * (1 - t) ** 2 * t;
    const c = 3 * (1 - t) * t * t;
    const d = t ** 3;
    out.push({ x: a * p0.x + b * c0.x + c * c1.x + d * p1.x, y: a * p0.y + b * c0.y + c * c1.y + d * p1.y });
  }
  return out;
};

/** Control-point distance of a React Flow bezier between two handles facing each other (curvature 0.25). */
const ctrl = (dist: number) => (dist >= 0 ? 0.5 * dist : 0.25 * 25 * Math.sqrt(-dist));

/** The line's path as points. */
export function linePath(line: Line, a: Box, b: Box): Pt[] {
  if (line.kind === "down") {
    const p0 = { x: a.x + a.w / 2, y: a.y + a.h };
    const p1 = { x: b.x + b.w / 2, y: b.y };
    const c = ctrl(p1.y - p0.y);
    return cubic(p0, { x: p0.x, y: p0.y + c }, { x: p1.x, y: p1.y - c }, p1);
  }
  if (line.kind === "right") {
    const p0 = { x: a.x + a.w, y: a.y + a.h / 2 };
    const p1 = { x: b.x, y: b.y + b.h / 2 };
    const c = ctrl(p1.x - p0.x);
    return cubic(p0, { x: p0.x + c, y: p0.y }, { x: p1.x - c, y: p1.y }, p1);
  }
  // side: out of the right side (70 % down) and back into the right side
  const p0 = { x: a.x + a.w, y: a.y + a.h * 0.7 };
  const p1 = { x: b.x + b.w, y: b.y + b.h / 2 };
  const c = Math.max(40, 0.25 * Math.abs(p1.y - p0.y));
  return cubic(p0, { x: p0.x + c, y: p0.y }, { x: p1.x + c, y: p1.y }, p1);
}

const inside = (p: Pt, b: Box, pad: number) => p.x > b.x - pad && p.x < b.x + b.w + pad && p.y > b.y - pad && p.y < b.y + b.h + pad;

/** Does the path cross box b (a segment between two points passing through it counts too)? */
export function pathHits(path: Pt[], b: Box, pad = 6): boolean {
  for (let k = 0; k < path.length; k++) {
    if (inside(path[k]!, b, pad)) return true;
    if (k > 0) {
      const m = { x: (path[k]!.x + path[k - 1]!.x) / 2, y: (path[k]!.y + path[k - 1]!.y) / 2 };
      if (inside(m, b, pad)) return true;
    }
  }
  return false;
}

export function boxesOverlap(a: Box, b: Box, gap = 0): boolean {
  return a.x < b.x + b.w + gap && b.x < a.x + a.w + gap && a.y < b.y + b.h + gap && b.y < a.y + a.h + gap;
}

/** How bad a layout is: lines through boxes count most, then line length. */
export function layoutCost(boxes: Map<string, Box>, lines: Line[]): { hits: number; length: number } {
  let hits = 0;
  let length = 0;
  const all = [...boxes];
  for (const l of lines) {
    const a = boxes.get(l.from);
    const b = boxes.get(l.to);
    if (!a || !b || a === b) continue;
    const path = linePath(l, a, b);
    for (let k = 1; k < path.length; k++) length += Math.hypot(path[k]!.x - path[k - 1]!.x, path[k]!.y - path[k - 1]!.y);
    // bounding box of the line first: most boxes are nowhere near it
    let x0 = Infinity,
      x1 = -Infinity,
      y0 = Infinity,
      y1 = -Infinity;
    for (const p of path) {
      x0 = Math.min(x0, p.x);
      x1 = Math.max(x1, p.x);
      y0 = Math.min(y0, p.y);
      y1 = Math.max(y1, p.y);
    }
    // ignore the first and last bit of the line, where it leaves and enters its own boxes
    const mid = path.slice(1, -1);
    for (const [id, bx] of all) {
      if (id === l.from || id === l.to) continue;
      if (bx.x > x1 + 6 || bx.x + bx.w < x0 - 6 || bx.y > y1 + 6 || bx.y + bx.h < y0 - 6) continue;
      if (pathHits(mid, bx)) hits++;
    }
  }
  return { hits, length };
}
