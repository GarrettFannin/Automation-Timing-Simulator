import { describe, expect, it } from "vitest";
import { readXlsx, writeXlsx } from "../src/io/xlsx.js";
import { COLUMNS, exportWorkbook, importRows, parseStart, parseTsv, pasteCells, setCell, startText, tableRows, toTsv } from "../src/edit/stepTable.js";
import { validateProject } from "../src/validateProject.js";
import { buildModel } from "../src/engine/model.js";
import { simulate } from "../src/engine/simulate.js";
import { steadyState } from "../src/engine/results.js";
import { APP, config, library, sample } from "./helpers.js";

const cycle = (p: ReturnType<typeof sample>) => steadyState(simulate(buildModel(p, library, "typ")))!.cycleMs;
const errors = (p: ReturnType<typeof sample>) => validateProject(p, library, config, APP).filter((i) => i.severity === "error");

describe("xlsx reader / writer", () => {
  it("round-trips text, numbers, empty cells and special characters", () => {
    const data = writeXlsx([{ name: "S", header: true, rows: [["a", "b & <c>", "", 5.5], [undefined, 0.1, 'q"uote', "x\ny"]] }, { name: "T", rows: [["z"]] }]);
    const back = readXlsx(data);
    expect(back.map((s) => s.name)).toEqual(["S", "T"]);
    expect(back[0]!.rows).toEqual([["a", "b & <c>", "", "5.5"], ["", "0.1", 'q"uote', "x\ny"]]);
  });
  it("says clearly when a file is not a workbook", () => {
    expect(() => readXlsx(new TextEncoder().encode("Step,Device\n"))).toThrow(/not an Excel workbook/);
  });
});

describe("starts when as text", () => {
  it("every start condition of the mast cell that is simple text parses back to the same condition", () => {
    const p = sample("tmh-mast-cell");
    let n = 0;
    for (const s of p.steps) {
      const t = startText(p, s.id, s.startWhen);
      if (t === undefined) continue;
      n++;
      expect(parseStart(p, s.id, t).cond).toEqual(s.startWhen);
    }
    expect(n).toBeGreaterThan(60);
  });
  it("reads the forms people type", () => {
    const p = sample("tmh-mast-cell");
    expect(parseStart(p, "RB1_toL", "rb1_out done").cond).toEqual({ step: "RB1_out", is: "done" });
    expect(parseStart(p, "RB1_toL", "RB1_inn started + 8 s").cond).toEqual({ afterStep: "RB1_inn", event: "started", delay: 8000 });
    expect(parseStart(p, "RB1_toL", "RB1_inn started +500ms (previous cycle)").cond).toEqual({ afterStep: "RB1_inn", event: "started", delay: 500, part: "previous" });
    expect(parseStart(p, "RB1_toL", "RB1_out done and IN_crowd done").cond).toEqual({ all: [{ step: "RB1_out", is: "done" }, { step: "IN_crowd", is: "done" }] });
    expect(parseStart(p, "RB1_toL", "Weld_LH is working").cond).toEqual({ block: "Weld_LH", is: "working" });
    expect(parseStart(p, "RB1_toL", "previous cycle complete").cond).toEqual({ step: "RB1_home", is: "done", part: "previous" });
    expect(parseStart(p, "RB1_toL", "nope done").error).toMatch(/no step "nope"/);
    expect(parseStart(p, "RB1_toL", "A done and B done or C done").error).toMatch(/only "and" or only "or"/);
  });
});

describe("table cells", () => {
  it("sets times in seconds, ranges, labels, devices and actions", () => {
    let p = sample("tmh-mast-cell");
    const set = (step: string, a: number, k: Parameters<typeof setCell>[4], t: string) => {
      const r = setCell(p, library, step, a, k, t);
      expect(r.error).toBeUndefined();
      p = r.project;
    };
    set("LH_W_arc", 0, "time", "40");
    set("LH_W_arc", 0, "min", "36,5");
    set("LH_W_arc", 0, "max", "45 s");
    set("LH_W_arc", 0, "does", "weld, long part");
    expect(p.steps.find((s) => s.id === "LH_W_arc")!.actions[0]).toEqual({ do: "Weld_LH.work", time: { min: 36500, typ: 40000, max: 45000 }, label: "weld, long part" });
    const row = tableRows(p, library, ["LH_W_arc"])[0]!;
    expect([row.cells.time, row.cells.min, row.cells.max]).toEqual(["40", "36.5", "45"]);
    expect(setCell(p, library, "LH_W_arc", 0, "min", "41").error).toMatch(/Min ≤ time ≤ max/);
    expect(setCell(p, library, "LH_W_arc", 0, "device", "Nothing").error).toMatch(/no device "Nothing"/);
    expect(setCell(p, library, "LH_W_arc", 0, "action", "fly").error).toMatch(/has no action "fly"/);
    set("LH_W_arc", 0, "action", "move");
    expect(p.steps.find((s) => s.id === "LH_W_arc")!.actions[0]).toMatchObject({ do: "Weld_LH.move" });
    set("LH_W_arc", 0, "id", "LH_arc");
    expect(p.steps.some((s) => s.id === "LH_arc")).toBe(true);
    expect(JSON.stringify(p)).not.toContain('"LH_W_arc"');
  });

  it("paste from Excel fills cells and adds steps below the last row", () => {
    const p0 = sample("tmh-mast-cell");
    const ids = p0.steps.filter((s) => s.subsystem === "Cell").map((s) => s.id);
    const rows = tableRows(p0, library, ids);
    const cols = COLUMNS.map((c) => c.key);
    // Step, Description, Starts when, Waited for (read only), Device, Action, To, Time, Min, Max, Does
    const text = toTsv([
      ["New_A", "first new", "RB1_home done", "", "RB1", "move", "", "3.5", "", "", "to somewhere"],
      ["New_B", "", "New_A done + 0.5 s", "", "Camera", "work", "", "1.2", "", "", "picture"],
    ]);
    const r = pasteCells(p0, library, rows, rows.length, "id", cols, parseTsv(text), "Cell");
    expect(r.problems).toEqual([]);
    expect(r.created).toEqual(["New_A", "New_B"]);
    const b = r.project.steps.find((s) => s.id === "New_B")!;
    expect(b).toMatchObject({ subsystem: "Cell", actions: [{ do: "Camera.work", time: 1200, label: "picture" }], startWhen: { afterStep: "New_A", event: "done", delay: 500 } });
    expect(b.layout).toBeDefined();
  });
});

describe("Excel export and import", () => {
  it("exporting the mast cell and importing it back changes nothing", () => {
    const p = sample("tmh-mast-cell");
    const sheets = readXlsx(exportWorkbook(p, library, APP));
    expect(sheets.map((s) => s.name)).toEqual(["Steps", "Devices", "Help"]);
    const r = importRows(p, library, config, sheets[0]!.rows);
    expect(r.problems).toEqual([]);
    expect(r.created).toEqual([]);
    expect(r.updated).toEqual([]);
    expect(r.missing).toEqual([]);
    expect(r.project).toEqual(p);
  });

  it("edits made in Excel come back: times, new steps, new devices; missing steps are listed, not deleted", () => {
    const p = sample("tmh-mast-cell");
    const rows = readXlsx(exportWorkbook(p, library, APP))[0]!.rows;
    const h = rows[0]!;
    const c = (name: string) => h.indexOf(name);
    const arc = rows.findIndex((r) => r[c("Step")] === "LH_W_arc");
    rows[arc]![c("Time (s)")] = "30";
    const line: Record<string, string> = { Subsystem: "Cell", Step: "LH_cool", Description: "air cool", Device: "Cooler_LH", "Time (s)": "2", Does: "cool", "Starts when": "LH_W_arc done" };
    rows.splice(arc + 1, 0, h.map((t) => line[t] ?? ""));
    const gone = rows.findIndex((r) => r[c("Step")] === "LH_picture");
    rows.splice(gone, 1);
    const r = importRows(p, library, config, rows);
    expect(r.problems).toEqual([]);
    expect(r.updated).toEqual(["LH_W_arc"]);
    expect(r.created).toEqual(["LH_cool"]);
    expect(r.newDevices).toEqual(["Cooler_LH"]);
    expect(r.missing).toEqual(["LH_picture"]);
    expect(r.project.steps.find((s) => s.id === "LH_cool")).toMatchObject({ subsystem: "Cell", actions: [{ do: "Cooler_LH.move", time: 2000, label: "cool" }] });
    expect(r.project.blocks.find((b) => b.id === "Cooler_LH")).toMatchObject({ type: "robot@1", subsystem: "Cell" });
    expect(errors(r.project)).toEqual([]);
    expect(cycle(r.project)).toBeLessThan(cycle(p));
  });

  it("a partial sheet (only Step and Time) changes only the times", () => {
    const p = sample("tmh-mast-cell");
    const r = importRows(p, library, config, [["Step", "Time (s)"], ["LH_W_arc", "35"]]);
    expect(r.problems).toEqual([]);
    expect(r.project.steps.find((s) => s.id === "LH_W_arc")!.actions[0]).toEqual({ do: "Weld_LH.work", time: 35000, label: "weld (arc on)" });
    expect(r.updated).toEqual(["LH_W_arc"]);
  });

  it("explains a sheet with no Step column", () => {
    const r = importRows(sample("tmh-mast-cell"), library, config, [["Name", "Seconds"], ["x", "1"]]);
    expect(r.problems[0]).toMatch(/No "Step" column/);
  });
});
