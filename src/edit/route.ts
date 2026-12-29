import type { Box, Pt } from "./layout.js";

/**
 * Lines of the step chart drawn square, in the spaces between boxes: out of the bottom of a box, along the gap
 * under its row, down the gap beside a column, along the gap above the target's row, and into the top of the target.
 * Several lines leaving (or entering) one box use different points along its edge, and lines sharing a gap are
 * spread across it, so they do not lie on top of each other. Arrange uses the same routes to score a layout.
 */

export interface RouteLine {
  /** a key that stays the same while the line exists (spreads lines in shared gaps) */
  key: string;
  from: string;
  to: string;
  /**
   * down: bottom to top (step chart); side: right to right (previous cycle); across: right side to left side
   * (device diagram, machine overview: the same routing turned on its side).
   */
  kind: "down" | "side" | "across";
}

/** Clearance from a box, px. */
const CLEAR = 10;
/** Spacing between neighbouring lines in one gap, px. */
const SPREAD = 6;

const hash = (s: string) => {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return (h >>> 0) / 4294967296;
};
/** Offset in a shared gap: -2..2 steps of SPREAD, from the line's key. */
const laneOf = (key: string) => (Math.floor(hash(key) * 5) - 2) * SPREAD;

const hitsH = (y: number, x0: number, x1: number, boxes: Box[]) =>
  boxes.filter((b) => y > b.y - 2 && y < b.y + b.h + 2 && Math.max(x0, x1) > b.x + 2 && Math.min(x0, x1) < b.x + b.w - 2);
const hitsV = (x: number, y0: number, y1: number, boxes: Box[]) =>
  boxes.filter((b) => x > b.x - 2 && x < b.x + b.w + 2 && Math.max(y0, y1) > b.y + 2 && Math.min(y0, y1) < b.y + b.h - 2);

/** How many boxes a route passes through (ends excluded). */
export function routeHits(pts: Pt[], boxes: Box[]): number {
  const hit = new Set<Box>();
  for (let k = 1; k < pts.length; k++) {
    const a = pts[k - 1]!;
    const b = pts[k]!;
    const list = Math.abs(a.y - b.y) < 0.5 ? hitsH(a.y, a.x, b.x, boxes) : hitsV(a.x, a.y, b.y, boxes);
    list.forEach((x) => hit.add(x));
  }
  return hit.size;
}

const len = (pts: Pt[]) => pts.slice(1).reduce((s, p, k) => s + Math.abs(p.x - pts[k]!.x) + Math.abs(p.y - pts[k]!.y), 0);

/** Drop repeated and straight-through points. */
function tidy(pts: Pt[]): Pt[] {
  const out: Pt[] = [];
  for (const p of pts) {
    const q = out[out.length - 1];
    if (q && Math.abs(q.x - p.x) < 0.5 && Math.abs(q.y - p.y) < 0.5) continue;
    out.push(p);
  }
  for (let k = out.length - 2; k > 0; k--) {
    const a = out[k - 1]!;
    const b = out[k]!;
    const c = out[k + 1]!;
    if ((Math.abs(a.x - b.x) < 0.5 && Math.abs(b.x - c.x) < 0.5) || (Math.abs(a.y - b.y) < 0.5 && Math.abs(b.y - c.y) < 0.5))
      out.splice(k, 1);
  }
  return out;
}

/** The first y at or below `y` where a level run from x0 to x1 meets no box. */
function clearBelow(y: number, x0: number, x1: number, boxes: Box[]): number {
  for (let k = 0; k < 12; k++) {
    const h = hitsH(y, x0, x1, boxes);
    if (!h.length) return y;
    y = Math.max(...h.map((b) => b.y + b.h)) + CLEAR;
  }
  return y;
}
/** The first y at or above `y` where a level run from x0 to x1 meets no box. */
function clearAbove(y: number, x0: number, x1: number, boxes: Box[]): number {
  for (let k = 0; k < 12; k++) {
    const h = hitsH(y, x0, x1, boxes);
    if (!h.length) return y;
    y = Math.min(...h.map((b) => b.y)) - CLEAR;
  }
  return y;
}

/**
 * The route of one line. `out` / `inn`: where along the bottom (top) edge it leaves (enters), as an offset from the
 * middle. `others`: every box except the two it joins.
 */
export function routeOne(line: RouteLine, a: Box, b: Box, others: Box[], out = 0, inn = 0): Pt[] {
  const lane = laneOf(line.key);
  if (line.kind === "side") {
    // previous cycle: out of the right side, round the right of both boxes, back into the right side
    const S = { x: a.x + a.w, y: a.y + a.h * 0.7 };
    const T = { x: b.x + b.w, y: b.y + b.h / 2 };
    let x = Math.max(S.x, T.x) + 2 * CLEAR + lane + 8;
    for (let k = 0; k < 12; k++) {
      const h = hitsV(x, S.y, T.y, others).concat(hitsH(S.y, S.x, x, others), hitsH(T.y, T.x, x, others));
      if (!h.length) break;
      x = Math.max(...h.map((q) => q.x + q.w)) + 2 * CLEAR + lane;
    }
    return tidy([S, { x, y: S.y }, { x, y: T.y }, T]);
  }
  const S = { x: a.x + a.w / 2 + out, y: a.y + a.h };
  const T = { x: b.x + b.w / 2 + inn, y: b.y };
  if (T.y < S.y + 2 * CLEAR) {
    // the target is not below: go round the right, like a previous-cycle line
    return routeOne({ ...line, kind: "side" }, a, b, others);
  }
  const candidates: Pt[][] = [];
  // straight down (with one jog in the gap above the target) when nothing is in the way
  const ym = clearAbove(T.y - CLEAR - 6 - lane / 2, S.x, T.x, others);
  if (ym > S.y) candidates.push(tidy([S, { x: S.x, y: ym }, { x: T.x, y: ym }, T]));
  // down a gap beside the target's column, or beside the source's column
  // every run keeps at least CLEAR from the boxes beside it, whatever its lane (-12..12), so a selected box's
  // outline never covers it
  const gaps = [b.x - CLEAR - 12, b.x + b.w + CLEAR + 12, a.x - CLEAR - 12, a.x + a.w + CLEAR + 12];
  for (const g of gaps) {
    const cx = g + lane;
    const y1 = clearBelow(S.y + CLEAR + lane / 2 + 6, S.x, cx, others);
    const y2 = clearAbove(T.y - CLEAR - lane / 2 - 6, cx, T.x, others);
    if (y2 <= y1) continue;
    candidates.push(tidy([S, { x: S.x, y: y1 }, { x: cx, y: y1 }, { x: cx, y: y2 }, { x: T.x, y: y2 }, T]));
  }
  if (!candidates.length) candidates.push(tidy([S, { x: S.x, y: (S.y + T.y) / 2 }, { x: T.x, y: (S.y + T.y) / 2 }, T]));
  const score = (p: Pt[]) => routeHits(p, others) * 100000 + len(p) + (p.length - 2) * 30;
  return candidates.reduce((best, p) => (score(p) < score(best) ? p : best));
}

/**
 * Routes for all lines among the boxes. Lines leaving one box get their own points along its bottom edge (ordered
 * by where they go, so they do not cross at the start); the same for lines entering a box at its top.
 */
export function routeAll(lines: RouteLine[], boxes: Map<string, Box>): Map<string, Pt[]> {
  const across = lines.filter((l) => l.kind === "across");
  if (!across.length) return routeVertical(lines, boxes);
  // left to right: route top to bottom with x and y swapped, then swap back
  const flip = (b: Box): Box => ({ x: b.y, y: b.x, w: b.h, h: b.w });
  const turned = new Map([...boxes].map(([id, b]) => [id, flip(b)]));
  const sideways = routeVertical(
    across.map((l) => ({ ...l, kind: "down" as const })),
    turned,
  );
  const out = routeVertical(
    lines.filter((l) => l.kind !== "across"),
    boxes,
  );
  for (const [k, pts] of sideways)
    out.set(
      k,
      pts.map((p) => ({ x: p.y, y: p.x })),
    );
  return out;
}

function routeVertical(lines: RouteLine[], boxes: Map<string, Box>): Map<string, Pt[]> {
  const outs = new Map<string, RouteLine[]>();
  const ins = new Map<string, RouteLine[]>();
  for (const l of lines) {
    if (l.kind !== "down" || !boxes.has(l.from) || !boxes.has(l.to)) continue;
    outs.set(l.from, [...(outs.get(l.from) ?? []), l]);
    ins.set(l.to, [...(ins.get(l.to) ?? []), l]);
  }
  const cx = (id: string) => boxes.get(id)!.x + boxes.get(id)!.w / 2;
  const port = (list: RouteLine[] | undefined, l: RouteLine, other: (l: RouteLine) => string, w: number) => {
    if (!list || list.length < 2) return 0;
    const sorted = [...list].sort((p, q) => cx(other(p)) - cx(other(q)) || (p.key < q.key ? -1 : 1));
    const step = Math.min(16, (w * 0.6) / (sorted.length - 1));
    return (sorted.indexOf(l) - (sorted.length - 1) / 2) * step;
  };
  const all = [...boxes.entries()];
  const out = new Map<string, Pt[]>();
  for (const l of lines) {
    const a = boxes.get(l.from);
    const b = boxes.get(l.to);
    if (!a || !b) continue;
    const others = all.filter(([id]) => id !== l.from && id !== l.to).map(([, x]) => x);
    out.set(
      l.key,
      routeOne(
        l,
        a,
        b,
        others,
        port(outs.get(l.from), l, (x) => x.to, a.w),
        port(ins.get(l.to), l, (x) => x.from, b.w),
      ),
    );
  }
  return out;
}

type Seg = { v: boolean; c: number; a: number; b: number; r: number };
function segmentsOf(routes: Pt[][]): Seg[] {
  const segs: Seg[] = [];
  routes.forEach((pts, r) => {
    for (let k = 1; k < pts.length; k++) {
      const p = pts[k - 1]!;
      const q = pts[k]!;
      if (Math.abs(p.x - q.x) < 0.5) segs.push({ v: true, c: p.x, a: Math.min(p.y, q.y), b: Math.max(p.y, q.y), r });
      else segs.push({ v: false, c: p.y, a: Math.min(p.x, q.x), b: Math.max(p.x, q.x), r });
    }
  });
  return segs;
}
/** Pairs of segments of different lines, same direction, at most `near` apart, side by side for more than `long`. */
function closePairs(routes: Pt[][], near: number, long: number): number {
  let n = 0;
  for (const v of [true, false]) {
    const segs = segmentsOf(routes)
      .filter((s) => s.v === v)
      .sort((p, q) => p.c - q.c);
    for (let i = 0; i < segs.length; i++) {
      const s = segs[i]!;
      for (let j = i + 1; j < segs.length && segs[j]!.c - s.c <= near; j++) {
        const t = segs[j]!;
        if (s.r !== t.r && Math.min(s.b, t.b) - Math.max(s.a, t.a) > long) n++;
      }
    }
  }
  return n;
}

/** Pairs of lines that run on top of each other for more than a short stretch (same gap, same place). */
export function overlappingRuns(routes: Pt[][]): number {
  return closePairs(routes, 2, 20);
}

/**
 * Pairs of lines that run side by side in one gap (a few px apart) for a long stretch: a bundle that is hard to
 * follow, though no line lies exactly on another.
 */
export function bundledRuns(routes: Pt[][], near = 20, long = 60): number {
  return closePairs(routes, near, long);
}

/** An SVG path through the points, with small rounded corners. */
export function roundedPath(pts: Pt[], r = 6): string {
  if (pts.length < 2) return "";
  let d = `M ${pts[0]!.x} ${pts[0]!.y}`;
  for (let k = 1; k < pts.length - 1; k++) {
    const p = pts[k - 1]!;
    const c = pts[k]!;
    const n = pts[k + 1]!;
    const r1 = Math.min(r, Math.hypot(c.x - p.x, c.y - p.y) / 2, Math.hypot(n.x - c.x, n.y - c.y) / 2);
    const ux = Math.sign(c.x - p.x);
    const uy = Math.sign(c.y - p.y);
    const vx = Math.sign(n.x - c.x);
    const vy = Math.sign(n.y - c.y);
    d += ` L ${c.x - ux * r1} ${c.y - uy * r1} Q ${c.x} ${c.y} ${c.x + vx * r1} ${c.y + vy * r1}`;
  }
  const last = pts[pts.length - 1]!;
  return `${d} L ${last.x} ${last.y}`;
}

/** Where to put a line's label: the middle of its longest run. */
export function labelPoint(pts: Pt[]): Pt {
  let best = { x: pts[0]!.x, y: pts[0]!.y };
  let bl = -1;
  for (let k = 1; k < pts.length; k++) {
    const l = Math.abs(pts[k]!.x - pts[k - 1]!.x) + Math.abs(pts[k]!.y - pts[k - 1]!.y);
    if (l > bl) {
      bl = l;
      best = { x: (pts[k]!.x + pts[k - 1]!.x) / 2, y: (pts[k]!.y + pts[k - 1]!.y) / 2 };
    }
  }
  return best;
}
