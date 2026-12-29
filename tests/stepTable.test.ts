import { describe, expect, it } from "vitest";
import { readXlsx, writeXlsx } from "../src/io/xlsx.js";
import {
  COLUMNS,
  addActionTo,
  insertStep,
  exportWorkbook,
  deleteRows,
  importRows,
  importWorkbook,
  parseStart,
  parseTsv,
  pasteCells,
  setCell,
  startText,
  tableRows,
  toTsv,
} from "../src/edit/stepTable.js";
import { validateProject } from "../src/validateProject.js";
import { buildModel } from "../src/engine/model.js";
import { simulate } from "../src/engine/simulate.js";
import { steadyState } from "../src/engine/results.js";
import { APP, config, library, projectFromYaml, sample } from "./helpers.js";

const cycle = (p: ReturnType<typeof sample>) => steadyState(simulate(buildModel(p, library, "typ")))!.cycleMs;
const errors = (p: ReturnType<typeof sample>) => validateProject(p, library, config, APP).filter((i) => i.severity === "error");

describe("xlsx reader / writer", () => {
  it("round-trips text, numbers, empty cells and special characters", () => {
    const data = writeXlsx([
      {
        name: "S",
        header: true,
        rows: [
          ["a", "b & <c>", "", 5.5],
          [undefined, 0.1, 'q"uote', "x\ny"],
        ],
      },
      { name: "T", rows: [["z"]] },
    ]);
    const back = readXlsx(data);
    expect(back.map((s) => s.name)).toEqual(["S", "T"]);
    expect(back[0]!.rows).toEqual([
      ["a", "b & <c>", "", "5.5"],
      ["", "0.1", 'q"uote', "x\ny"],
    ]);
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
    expect(parseStart(p, "RB1_toL", "RB1_inn started +500ms (previous cycle)").cond).toEqual({
      afterStep: "RB1_inn",
      event: "started",
      delay: 500,
      part: "previous",
    });
    expect(parseStart(p, "RB1_toL", "RB1_out done and IN_crowd done").cond).toEqual({
      all: [
        { step: "RB1_out", is: "done" },
        { step: "IN_crowd", is: "done" },
      ],
    });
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
    expect(p.steps.find((s) => s.id === "LH_W_arc")!.actions[0]).toEqual({
      do: "Weld_LH.work",
      time: { min: 36500, typ: 40000, max: 45000 },
      label: "weld, long part",
    });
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
    const cols = COLUMNS.map((c) => c.key).filter((k) => !["start", "ran", "late"].includes(k));
    // Step, Description, Starts when, Waited for (read only), Device, Action, To, Time, Min, Max, Does
    const text = toTsv([
      ["New_A", "first new", "RB1_home done", "", "RB1", "move", "", "3.5", "", "", "to somewhere"],
      ["New_B", "", "New_A done + 0.5 s", "", "Camera", "work", "", "1.2", "", "", "picture"],
    ]);
    const r = pasteCells(p0, library, rows, rows.length, "id", cols, parseTsv(text), "Cell");
    expect(r.problems).toEqual([]);
    expect(r.created).toEqual(["New_A", "New_B"]);
    const b = r.project.steps.find((s) => s.id === "New_B")!;
    expect(b).toMatchObject({
      subsystem: "Cell",
      actions: [{ do: "Camera.work", time: 1200, label: "picture" }],
      startWhen: { afterStep: "New_A", event: "done", delay: 500 },
    });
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

  it("edits made in Excel come back: times, new steps, new devices (Devices sheet); missing steps are listed, not deleted", () => {
    const p = sample("tmh-mast-cell");
    const sheets = readXlsx(exportWorkbook(p, library, APP));
    const rows = sheets[0]!.rows;
    const h = rows[0]!;
    const c = (name: string) => h.indexOf(name);
    const arc = rows.findIndex((r) => r[c("Step")] === "LH_W_arc");
    rows[arc]![c("Set time (s)")] = "30";
    const line: Record<string, string> = {
      Subsystem: "Cell",
      Step: "LH_cool",
      Description: "air cool",
      Device: "Cooler_LH",
      Action: "move",
      "Set time (s)": "2",
      Does: "cool",
      "Starts when": "LH_W_arc done",
    };
    rows.splice(
      arc + 1,
      0,
      h.map((t) => line[t] ?? ""),
    );
    const gone = rows.findIndex((r) => r[c("Step")] === "LH_picture");
    rows.splice(gone, 1);
    // without a Devices row the new device is not made up: the row is kept, shown yellow
    const alone = importRows(p, library, config, rows);
    expect(alone.problems.join(" ")).toMatch(/Not in the machine .*Cooler_LH/);
    expect(alone.project.blocks.some((b) => b.id === "Cooler_LH")).toBe(false);
    expect(alone.project.steps.find((s) => s.id === "LH_cool")!.actions).toEqual([{ do: "Cooler_LH.move", label: "cool" }]);
    expect(JSON.stringify(errors(alone.project))).toMatch(/no block named \\"Cooler_LH\\"/);
    // with a Devices row (Type given) it is added, then the step uses it
    const dv = sheets[1]!.rows;
    const d = (t: string) => dv[0]!.indexOf(t);
    const row = dv[0]!.map(() => "");
    row[d("Device")] = "Cooler_LH";
    row[d("Type")] = "Robot / task resource";
    row[d("Subsystem")] = "Cell";
    dv.push(row);
    const r = importWorkbook(p, library, config, sheets);
    expect(r.problems).toEqual([]);
    expect(r.updated).toEqual(["LH_W_arc"]);
    expect(r.created).toEqual(["LH_cool"]);
    expect(r.devices!.created).toEqual(["Cooler_LH"]);
    expect(r.missing).toEqual(["LH_picture"]);
    expect(r.project.steps.find((s) => s.id === "LH_cool")).toMatchObject({
      subsystem: "Cell",
      actions: [{ do: "Cooler_LH.move", time: 2000, label: "cool" }],
    });
    expect(r.project.blocks.find((b) => b.id === "Cooler_LH")).toMatchObject({ type: "robot@1", subsystem: "Cell" });
    expect(errors(r.project)).toEqual([]);
    expect(cycle(r.project)).toBeLessThan(cycle(p));
  });

  it("a partial sheet (only Step and Time) changes only the times", () => {
    const p = sample("tmh-mast-cell");
    const r = importRows(p, library, config, [
      ["Step", "Time (s)"],
      ["LH_W_arc", "35"],
    ]);
    expect(r.problems).toEqual([]);
    expect(r.project.steps.find((s) => s.id === "LH_W_arc")!.actions[0]).toEqual({
      do: "Weld_LH.work",
      time: 35000,
      label: "weld (arc on)",
    });
    expect(r.updated).toEqual(["LH_W_arc"]);
  });

  it("explains a sheet with no Step column", () => {
    const r = importRows(sample("tmh-mast-cell"), library, config, [
      ["Name", "Seconds"],
      ["x", "1"],
    ]);
    expect(r.problems[0]).toMatch(/No "Step" column/);
  });
});

describe("Excel round trip: renames and the Devices sheet (00.22.05)", () => {
  const book = (name: string) => {
    const p = sample(name);
    const sheets = readXlsx(exportWorkbook(p, library, APP));
    return { p, sheets, steps: sheets[0]!.rows, devices: sheets[1]!.rows };
  };
  const colOf = (rows: string[][], title: string) => rows[0]!.indexOf(title);

  it("exporting and importing the whole workbook back changes nothing (mast cell, split cell, Tack Up)", () => {
    for (const name of ["tmh-mast-cell", "tmh-mast-cell-subsystems", "tackup-swing-arms"]) {
      const { p, sheets } = book(name);
      const r = importWorkbook(p, library, config, sheets);
      expect(r.problems).toEqual([]);
      expect([r.created, r.updated, r.missing, r.renamed]).toEqual([[], [], [], []]);
      expect([r.devices!.created, r.devices!.updated, r.devices!.missing, [...r.devices!.renames]]).toEqual([[], [], [], []]);
      expect(r.project).toEqual(p);
    }
  });

  it("the key column is hidden in Excel", () => {
    const { p } = book("tmh-mast-cell");
    const sheets = readXlsx(exportWorkbook(p, library, APP));
    expect(sheets[0]!.rows[0]).toContain("Key (do not edit)");
    expect(sheets[1]!.rows[0]).toContain("Key (do not edit)");
  });

  it("a step renamed in Excel is renamed everywhere, not added as a new step", () => {
    const { p, sheets, steps } = book("tmh-mast-cell");
    const row = steps.findIndex((r) => r[colOf(steps, "Step")] === "LH_W_arc");
    steps[row]![colOf(steps, "Step")] = "LH_weld_arc";
    const r = importWorkbook(p, library, config, sheets);
    expect(r.problems).toEqual([]);
    expect(r.renamed).toEqual(["LH_W_arc -> LH_weld_arc"]);
    expect([r.created, r.missing]).toEqual([[], []]);
    expect(r.project.steps.some((s) => s.id === "LH_W_arc")).toBe(false);
    // the step that waited for it (typed "LH_W_arc done" in the sheet) now waits for the new name
    expect(JSON.stringify(r.project.steps)).not.toContain('"LH_W_arc"');
    expect(JSON.stringify(r.project.steps)).toContain('"LH_weld_arc"');
    expect(r.project.steps.length).toBe(p.steps.length);
  });

  it("two steps can swap names; a rename onto an existing step is refused and that step is not offered for deletion", () => {
    const { p, sheets, steps } = book("tmh-mast-cell");
    const c = colOf(steps, "Step");
    const a = steps.findIndex((r) => r[c] === "LH_W_arc");
    const b = steps.findIndex((r) => r[c] === "RH_W_arc");
    steps[a]![c] = "RH_W_arc";
    steps[b]![c] = "LH_W_arc";
    const r = importWorkbook(p, library, config, sheets);
    expect(r.problems).toEqual([]);
    expect(r.renamed.sort()).toEqual(["LH_W_arc -> RH_W_arc", "RH_W_arc -> LH_W_arc"]);
    expect(r.project.steps.find((s) => s.id === "RH_W_arc")!.actions).toEqual(p.steps.find((s) => s.id === "LH_W_arc")!.actions);

    const two = book("tmh-mast-cell");
    const x = two.steps.findIndex((r) => r[c] === "LH_W_arc");
    two.steps[x]![c] = "RH_W_tack";
    const r2 = importWorkbook(two.p, library, config, two.sheets);
    expect(r2.problems.join(" ")).toMatch(/cannot rename step "LH_W_arc" to "RH_W_tack"/);
    expect(r2.missing).toEqual([]);
    expect(r2.project.steps.find((s) => s.id === "LH_W_arc")).toEqual(two.p.steps.find((s) => s.id === "LH_W_arc"));
  });

  it("a copied row (same key) is a new step; the original keeps its name", () => {
    const { p, sheets, steps } = book("tmh-mast-cell");
    const c = colOf(steps, "Step");
    const a = steps.findIndex((r) => r[c] === "LH_W_arc");
    const copy = [...steps[a]!];
    copy[c] = "LH_W_arc2";
    steps.splice(a + 1, 0, copy);
    const r = importWorkbook(p, library, config, sheets);
    expect(r.renamed).toEqual([]);
    expect(r.created).toEqual(["LH_W_arc2"]);
    expect(r.project.steps.some((s) => s.id === "LH_W_arc")).toBe(true);
  });

  it("Devices sheet: rename, description, settings, positions, shared, subsystem; new device of a type", () => {
    const { p, sheets, devices, steps } = book("tackup-swing-arms");
    const d = (t: string) => colOf(devices, t);
    const arm = devices.findIndex((r) => r[d("Device")] === "SwingArmL");
    devices[arm]![d("Device")] = "ArmLeft";
    devices[arm]![d("Description")] = "left swing arm, valve V12";
    expect(devices[arm]![d("Settings")]).toContain("extend_time=900/1000/1200");
    devices[arm]![d("Settings")] = devices[arm]![d("Settings")]!.replace("extend_time=900/1000/1200", "extend_time=800/950/1100");
    const car = devices.findIndex((r) => r[d("Device")] === "Carriage3");
    expect(devices[car]![d("Positions")]).toMatch(/=/);
    devices[car]![d("Positions")] = devices[car]![d("Positions")] + "; park=100";
    const row = devices[0]!.map(() => "");
    row[d("Device")] = "Gripper1";
    row[d("Type")] = "Pneumatic cylinder";
    row[d("Description")] = "new gripper";
    devices.push(row);
    const r = importWorkbook(p, library, config, sheets);
    expect(r.problems).toEqual([]);
    expect([...r.devices!.renames]).toEqual([["SwingArmL", "ArmLeft"]]);
    expect(r.devices!.created).toEqual(["Gripper1"]);
    const L = r.project.blocks.find((b) => b.id === "ArmLeft")!;
    expect(L.label).toBe("left swing arm, valve V12");
    expect(L.params.extend_time).toEqual({ min: 800, typ: 950, max: 1100 });
    expect(r.project.blocks.find((b) => b.id === "Carriage3")!.positions.park).toBe(100);
    expect(r.project.blocks.find((b) => b.id === "Gripper1")!.type).toMatch(/^pneumatic_cylinder@/);
    // the Steps sheet still says SwingArmL: it follows the rename, in Device cells and in Starts when
    expect(steps.some((x) => x.includes("SwingArmL"))).toBe(true);
    expect(JSON.stringify(r.project)).not.toContain("SwingArmL");
    expect(r.created).toEqual([]);
    expect(r.newDevices).toEqual([]);
  });

  it("Devices sheet: bad settings and a rename onto an existing device are reported, not imported", () => {
    const { p, sheets, devices } = book("tackup-swing-arms");
    const d = (t: string) => colOf(devices, t);
    const arm = devices.findIndex((r) => r[d("Device")] === "SwingArmL");
    devices[arm]![d("Settings")] = "extend_time=1200/1000/900; colour=red";
    const armR = devices.findIndex((r) => r[d("Device")] === "SwingArmR");
    devices[armR]![d("Device")] = "Carriage3";
    const r = importWorkbook(p, library, config, sheets);
    expect(r.problems.join("\n")).toMatch(/extend_time=1200\/1000\/900 is not a number or min\/typ\/max in order/);
    expect(r.problems.join("\n")).toMatch(/"colour" is not a setting/);
    expect(r.problems.join("\n")).toMatch(/cannot rename "SwingArmR" to "Carriage3"/);
    expect(r.project.blocks.find((b) => b.id === "SwingArmL")!.params).toEqual(p.blocks.find((b) => b.id === "SwingArmL")!.params);
    expect(r.project.blocks.some((b) => b.id === "SwingArmR")).toBe(true);
  });
});

describe("Step table: the step row and its actions (00.22.07)", () => {
  it("rows carry the device type for the colour; Ran / Late are not exported", () => {
    const p = sample("weld-fixture-actions");
    const rows = tableRows(p, library);
    const weld = rows.filter((r) => r.step === "weld");
    expect(weld.map((r) => [r.first, r.cells.device, r.cat])).toEqual([
      [true, "Robot", "Motion"],
      [false, "Purge", "Process"],
      [false, "Robot", "Motion"],
      [false, "Fume", "Process"],
    ]);
    const head = readXlsx(exportWorkbook(p, library, APP))[0]!.rows[0]!;
    expect(head).not.toContain("Sim time (s)");
    expect(head).not.toContain("Start delay (s)");
  });
});

describe("Step table: delete rows, column widths (00.23.00)", () => {
  it("deleting rows removes those actions; a step whose rows all go is deleted", () => {
    const p = sample("weld-fixture-actions");
    const r = deleteRows(p, [
      { step: "weld", action: 1 },
      { step: "weld", action: 3 },
    ]);
    expect(r.actions).toBe(2);
    expect(r.steps).toEqual([]);
    expect(r.project.steps.find((s) => s.id === "weld")!.actions.map((a) => (typeof a === "string" ? a : a.do))).toEqual([
      "Robot.move",
      "Robot.work",
    ]);
    const r2 = deleteRows(p, [
      { step: "cool_home", action: 0 },
      { step: "cool_home", action: 1 },
      { step: "clamps_ok", action: -1 },
    ]);
    expect(r2.steps.sort()).toEqual(["clamps_ok", "cool_home"]);
    expect(r2.project.steps.length).toBe(p.steps.length - 2);
  });
  it("column widths are kept in the file (view.stepTable.widths) and read back", async () => {
    const { projectToYaml } = await import("../src/edit/model.js");
    const p = sample("weld-fixture-actions");
    p.view = { stepTable: { widths: { startsWhen: 320, does: 260 } } };
    const text = projectToYaml(p);
    expect(text).toMatch(/widths: \{ startsWhen: 320, does: 260 \}/);
    expect(projectFromYaml(text).view).toEqual({ stepTable: { widths: { startsWhen: 320, does: 260 } } });
  });
});

describe("Excel import: old column titles (00.23.04)", () => {
  it("a sheet with the old Time (s) title still imports into Set time", () => {
    const p = sample("weld-fixture-actions");
    const r = importRows(p, library, config, [
      ["Step", "Device", "Action", "Time (s)"],
      ["weld", "Robot", "move", "3"],
    ]);
    expect(r.problems).toEqual([]);
    expect(r.project.steps.find((s) => s.id === "weld")!.actions[0]).toMatchObject({ do: "Robot.move", time: 3000 });
  });
});

describe("Excel export: Start (s) from the last run (00.23.03)", () => {
  it("is written before Set time (s) when a run is given, and ignored on import", async () => {
    const { simulateAllModes } = await import("../src/engine/results.js");
    const { stepTimings } = await import("../src/engine/waits.js");
    const p = sample("weld-fixture-actions");
    const t = stepTimings(p, simulateAllModes(p, library).results.typ.run);
    const starts = new Map([...t].map(([id, x]) => [id, x.startMs]));
    const sheets = readXlsx(exportWorkbook(p, library, APP, starts));
    const rows = sheets[0]!.rows;
    const h = rows[0]!;
    expect(h.indexOf("Start (s)")).toBe(h.indexOf("Set time (s)") - 1);
    const weld = rows.find((r) => r[h.indexOf("Step")] === "weld")!;
    expect(Number(weld[h.indexOf("Start (s)")])).toBeCloseTo(starts.get("weld")! / 1000, 1);
    const r = importWorkbook(p, library, config, sheets);
    expect(r.problems).toEqual([]);
    expect(r.project).toEqual(p);
    expect(readXlsx(exportWorkbook(p, library, APP))[0]!.rows[0]).not.toContain("Start (s)");
  });
});

describe("New lines are not filled in; out-of-date runs (00.23.05)", () => {
  it("a new step gets a placeholder title (untitled_N), no start condition and no actions; the check lists it", async () => {
    const { isUntitled } = await import("../src/edit/model.js");
    const p = sample("weld-fixture-actions");
    const r = insertStep(p, "weld", undefined);
    expect(isUntitled(r.id)).toBe(true);
    const s = r.project.steps.find((x) => x.id === r.id)!;
    expect(s.startWhen).toBeUndefined();
    expect(s.actions).toEqual([]);
    expect(validateProject(r.project, library, config, APP).some((i) => i.message.includes("without a title"))).toBe(true);
  });
  it("an action is added only with both device and action", () => {
    const p = sample("weld-fixture-actions");
    const r = addActionTo(p, library, "cool_home", "ClampL", "retract");
    expect(r.error).toBeUndefined();
    expect(r.project.steps.find((x) => x.id === "cool_home")!.actions.at(-1)).toEqual("ClampL.retract");
    expect(addActionTo(p, library, "cool_home", "ClampL", "fly").error).toMatch(/no action "fly"/);
  });
  it("only changes that can affect results make a run out of date", async () => {
    const { resultSections, resultChanges } = await import("../src/engine/resultKey.js");
    const p = sample("weld-fixture-actions");
    const before = resultSections(p);
    const moved = structuredClone(p);
    moved.steps[0]!.layout = { x: 999, y: 999 };
    moved.steps[1]!.name = "renamed text";
    moved.blocks[0]!.label = "other label";
    moved.view = { stepTable: { widths: { does: 300 } } };
    expect(resultChanges(before, resultSections(moved))).toEqual([]);
    const timed = structuredClone(p);
    (timed.steps.find((s) => s.id === "weld")!.actions[0] as { time: number }).time = 3000;
    expect(resultChanges(before, resultSections(timed))).toEqual(["steps"]);
    const dev = structuredClone(p);
    dev.blocks.find((b) => b.id === "ClampL")!.params.extend_time = 700;
    expect(resultChanges(before, resultSections(dev))).toEqual(["devices and interlocks"]);
  });
});
