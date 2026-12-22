import { describe, expect, it } from "vitest";
import { arrangeDiagram, arrangeSteps, estimateStepSize, stepLayoutCost, stepLines } from "../src/edit/arrange.js";
import { routeAll, routeHits } from "../src/edit/route.js";
import { type Box, boxesOverlap, layoutCost } from "../src/edit/layout.js";
import { cycleInfo } from "../src/engine/cycle.js";
import { APP, CYL, projectFromYaml, sample } from "./helpers.js";

type P = ReturnType<typeof sample>;
function check(p: P) {
  let hits = 0;
  let overlaps = 0;
  for (const seq of cycleInfo(p).sequences) {
    const boxes = new Map<string, Box>(seq.indices.map((i) => [p.steps[i]!.id, { ...p.steps[i]!.layout!, ...estimateStepSize(p.steps[i]!) }]));
    hits += stepLayoutCost(boxes, stepLines(p, seq.indices)).hits;
    const bs = [...boxes.values()];
    for (let a = 0; a < bs.length; a++) for (let b = a + 1; b < bs.length; b++) if (boxesOverlap(bs[a]!, bs[b]!)) overlaps++;
  }
  return { hits, overlaps };
}

describe("Arrange step chart", () => {
  it("a device's steps share a column, rows follow the flow, nothing but positions changes", () => {
    const p = projectFromYaml(`
format: ats-project
formatVersion: 1
savedWith: "${APP}"
name: arrange
blocks:
  - { id: B, type: pneumatic_cylinder@1, params: ${CYL} }
  - { id: A, type: pneumatic_cylinder@1, params: ${CYL} }
steps:
  - { id: s1, actions: [A.extend] }
  - { id: s2, startWhen: { step: s1, is: done }, actions: [B.extend] }
  - { id: s3, startWhen: { step: s1, is: done }, actions: [A.retract] }
  - { id: gate, startWhen: { step: s2, is: done }, actions: [] }
`);
    const r = arrangeSteps(p);
    const at = (id: string) => r.project.steps.find((s) => s.id === id)!.layout!;
    // A's two steps share a column; the gate (no device) has no row of its own to take, so it joins a column
    expect(at("s1").x).toBe(at("s3").x);
    expect(r.lanes.length).toBeLessThanOrEqual(2);
    // s2 and s3 are in the same row; in one column they stack, in two they sit level
    expect(at("s3").y).toBeGreaterThan(at("s1").y);
    expect(at("s2").y).toBeGreaterThan(at("s1").y);
    expect(at("gate").y).toBeGreaterThan(at("s2").y);
    // every box of a column is in one straight line
    expect(new Set(r.project.steps.map((x) => x.layout!.x)).size).toBe(r.lanes.length);
    expect(r.project.steps.map(({ layout, ...s }) => s)).toEqual(p.steps.map(({ layout, ...s }) => s));
    // 4 steps: one column (fewer than 5 boxes never get a column of their own); the line s1 -> s3 goes round s2
    expect(check(r.project)).toEqual({ hits: 0, overlaps: 0 });
    expect(r.lanes).toHaveLength(1);
  });

  it("no boxes overlap; lines (drawn square in the gaps) run behind next to no boxes", () => {
    for (const name of ["tmh-mast-cell", "tmh-mast-cell-program-changes", "tackup-swing-arms", "weld-line", "clamp-slide"]) {
      const p = sample(name);
      const before = check(p);
      const r = arrangeSteps(p);
      const after = check(r.project);
      expect(after.overlaps, name).toBe(0);
      expect(after.hits, name).toBeLessThanOrEqual(Math.min(before.hits, 2));
      expect(r.linesThroughBoxes).toBe(after.hits);
    }
  }, 60000);

  it("uses the real box sizes: tall boxes push the next row down", () => {
    const p = sample("tackup-swing-arms");
    const sizes = new Map(p.steps.map((s) => [s.id, { w: 300, h: 200 }]));
    const r = arrangeSteps(p, undefined, sizes);
    const bs = r.project.steps.map((s) => ({ ...s.layout!, w: 300, h: 200 }));
    for (let a = 0; a < bs.length; a++) for (let b = a + 1; b < bs.length; b++) expect(boxesOverlap(bs[a]!, bs[b]!)).toBe(false);
  });
});

describe("Arrange: fewer, narrower columns", () => {
  it("every column holds at least 5 boxes; the mast cell gets much narrower", () => {
    for (const name of ["tmh-mast-cell", "tmh-mast-cell-program-changes", "tackup-swing-arms"]) {
      const p = sample(name);
      const r = arrangeSteps(p);
      for (const seq of cycleInfo(p).sequences) {
        if (seq.indices.length < 5) continue;
        const lanes = r.lanes.filter((l) => l !== "PinCell");
        expect(lanes.length, name).toBeLessThanOrEqual(Math.floor(seq.indices.length / 5));
      }
    }
    const mast = sample("tmh-mast-cell");
    const width = (p: P) => Math.max(...p.steps.filter((x) => x.subsystem === "Cell").map((x) => x.layout!.x + estimateStepSize(x).w));
    expect(width(arrangeSteps(mast).project)).toBeLessThan(3300);
    expect(arrangeSteps(sample("tackup-swing-arms")).lanes.length).toBe(1);
  }, 60000);
});

describe("Arrange device diagram", () => {
  it("joined boxes in columns left to right, loose ones in a grid, no overlaps, no line through a box", () => {
    const nodes = ["A", "B", "C", "D", "E", "F", "G"].map((id) => ({ id, w: 240, h: 150 }));
    const edges = [
      { from: "A", to: "C" },
      { from: "B", to: "C" },
      { from: "A", to: "D" },
      { from: "C", to: "E" },
      { from: "A", to: "E" },
    ];
    const r = arrangeDiagram(nodes, edges);
    const at = (id: string) => r.pos.get(id)!;
    expect(at("C").x).toBeGreaterThan(at("A").x);
    expect(at("E").x).toBeGreaterThan(at("C").x);
    expect(at("F").y).toBeGreaterThan(Math.max(at("A").y, at("B").y, at("C").y) + 150);
    const boxes = new Map(nodes.map((n) => [n.id, { ...at(n.id), w: n.w, h: n.h }]));
    const bs = [...boxes.values()];
    for (let a = 0; a < bs.length; a++) for (let b = a + 1; b < bs.length; b++) expect(boxesOverlap(bs[a]!, bs[b]!)).toBe(false);
    expect(r.linesThroughBoxes).toBe(0);
    expect(layoutCost(boxes, edges.map((e) => ({ ...e, kind: "right" as const }))).hits).toBe(0);
  });
});

describe("Arrange device diagram with a loop of lines", () => {
  it("places every box (a loop can leave a column empty)", () => {
    const nodes = ["C3", "CC", "SL", "SR", "AC", "R", "Op"].map((id) => ({ id, w: 200, h: 120 }));
    const edges = [
      { from: "C3", to: "CC" },
      { from: "CC", to: "SL" },
      { from: "CC", to: "SR" },
      { from: "SL", to: "AC" },
      { from: "SR", to: "AC" },
      { from: "AC", to: "C3" },
      { from: "AC", to: "R" },
      { from: "C3", to: "R" },
    ];
    const r = arrangeDiagram(nodes, edges);
    for (const n of nodes) expect(Number.isFinite(r.pos.get(n.id)!.x) && Number.isFinite(r.pos.get(n.id)!.y), n.id).toBe(true);
    const bs = nodes.map((n) => ({ ...r.pos.get(n.id)!, w: n.w, h: n.h }));
    for (let a = 0; a < bs.length; a++) for (let b = a + 1; b < bs.length; b++) expect(boxesOverlap(bs[a]!, bs[b]!)).toBe(false);
  });
});

describe("Lines drawn square in the gaps", () => {
  it("go round a box in the way, and spread where they leave one box", () => {
    const boxes = new Map([
      ["a", { x: 0, y: 0, w: 200, h: 60 }],
      ["mid", { x: 0, y: 110, w: 200, h: 60 }],
      ["b", { x: 0, y: 220, w: 200, h: 60 }],
      ["c", { x: 250, y: 220, w: 200, h: 60 }],
    ]);
    const r = routeAll(
      [
        { key: "a>b", from: "a", to: "b", kind: "down" },
        { key: "a>c", from: "a", to: "c", kind: "down" },
        { key: "a>mid", from: "a", to: "mid", kind: "down" },
      ],
      boxes,
    );
    expect(routeHits(r.get("a>b")!, [boxes.get("mid")!, boxes.get("c")!])).toBe(0);
    expect(routeHits(r.get("a>c")!, [boxes.get("mid")!, boxes.get("b")!])).toBe(0);
    // every run is level or upright
    for (const pts of r.values()) for (let k = 1; k < pts.length; k++) expect(pts[k]!.x === pts[k - 1]!.x || pts[k]!.y === pts[k - 1]!.y).toBe(true);
    // three lines leave a at three different points
    expect(new Set([...r.values()].map((p) => p[0]!.x)).size).toBe(3);
  });
});
