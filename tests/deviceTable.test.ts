import { describe, expect, it } from "vitest";
import {
  addInterlock,
  deleteDeviceRows,
  deviceRows,
  insertDevice,
  isUntitledDevice,
  parseRequires,
  requiresText,
  setDeviceCell,
} from "../src/edit/deviceTable.js";
import { projectToYaml } from "../src/edit/model.js";
import { validateProject } from "../src/validateProject.js";
import { APP, config, library, projectFromYaml, sample } from "./helpers.js";

describe("Device table (00.24.00)", () => {
  it("one row per device, then one per further interlock; settings as a summary", () => {
    const p = sample("tackup-swing-arms");
    const rows = deviceRows(p, library);
    expect(rows.filter((r) => r.first).map((r) => r.block)).toEqual(p.blocks.map((b) => b.id));
    const arm = rows.find((r) => r.block === "SwingArmL")!;
    expect(arm.cells).toMatchObject({ type: "Pneumatic cylinder", action: "extend", requires: "signal CarriageClear", onBlocked: "wait" });
    expect(arm.cells.settings).toContain("extend_time 900/1000/1200");
    const car = rows.find((r) => r.block === "Carriage3")!;
    expect(car.cells.positions).toBe("home=0; work=3000");
    expect(car.whenTarget).toBe("target > 2500 mm");
  });

  it("conditions: cell text and back; not, and / or; positions are left to the side panel", () => {
    const p = sample("weld-fixture-actions");
    const robot = p.blocks.find((b) => b.id === "Robot")!;
    const t = requiresText(robot.interlocks[0]!.requires)!;
    expect(t).toBe("ClampL is extended and ClampR is extended");
    expect(parseRequires(p, t).cond).toEqual(robot.interlocks[0]!.requires);
    expect(parseRequires(p, "Locator is not retracted or ClampL is extended").cond).toEqual({
      any: [{ not: { block: "Locator", is: "retracted" } }, { block: "ClampL", is: "extended" }],
    });
    expect(parseRequires(p, "a is x and b is y or c is z").error).toMatch(/only "and" or only "or"/);
    expect(parseRequires(p, "Nothing is here").error).toMatch(/no device "Nothing"/);
    expect(requiresText({ block: "Carriage3", position: { below: 2500 } })).toBeUndefined();
  });

  it("cells: rename everywhere, description, positions, shared, an interlock's action / condition / if blocked", () => {
    const p = sample("weld-fixture-actions");
    const r = setDeviceCell(p, library, "ClampL", -1, "id", "ClampLeft");
    expect(r.renamedTo).toBe("ClampLeft");
    expect(JSON.stringify(r.project)).not.toContain('"ClampL"');
    expect(JSON.stringify(r.project.blocks.find((b) => b.id === "Robot")!.interlocks)).toContain("ClampLeft");
    expect(setDeviceCell(p, library, "Locator", -1, "positions", "home=0").error).toMatch(/not an axis/);
    const t = sample("tackup-swing-arms");
    const car = setDeviceCell(t, library, "Carriage3", -1, "positions", "home=0; work=3000; park=100").project;
    expect(car.blocks.find((b) => b.id === "Carriage3")!.positions).toEqual({ home: 0, work: 3000, park: 100 });
    expect(setDeviceCell(t, library, "Carriage3", -1, "positions", "home 0").error).toMatch(/name=mm/);
    let q = p;
    q = setDeviceCell(q, library, "Robot", 0, "onBlocked", "fault").project;
    expect(q.blocks.find((b) => b.id === "Robot")!.interlocks[0]!.onBlocked).toBe("fault");
    q = setDeviceCell(q, library, "Robot", 0, "requires", "ClampL is extended").project;
    expect(q.blocks.find((b) => b.id === "Robot")!.interlocks[0]!.requires).toEqual({ block: "ClampL", is: "extended" });
    expect(setDeviceCell(q, library, "Robot", 0, "action", "fly").error).toMatch(/no action "fly"/);
    expect(setDeviceCell(p, library, "ClampL", -1, "id", "ClampR").error).toMatch(/already a device/);
  });

  it("a new interlock needs both its action and its condition, and waits by default", () => {
    const p = sample("weld-fixture-actions");
    const r = addInterlock(p, library, "ClampL", "retract", "Robot is idle");
    expect(r.error).toBeUndefined();
    expect(r.project.blocks.find((b) => b.id === "ClampL")!.interlocks).toEqual([
      { action: "retract", requires: { block: "Robot", is: "idle" }, onBlocked: "wait" },
    ]);
  });

  it("delete: a device's first row takes the device with its interlocks; other rows one interlock", () => {
    const p = sample("weld-fixture-actions");
    const one = addInterlock(p, library, "Robot", "move", "ClampL is extended").project;
    const rows = deviceRows(one, library).filter((r) => r.block === "Robot");
    expect(rows.length).toBe(2);
    const a = deleteDeviceRows(one, [rows[1]!]);
    expect(a.interlocks).toBe(1);
    expect(a.project.blocks.find((b) => b.id === "Robot")!.interlocks.length).toBe(1);
    const b = deleteDeviceRows(one, [rows[0]!]);
    expect(b.devices).toEqual(["Robot"]);
    expect(b.project.blocks.some((x) => x.id === "Robot")).toBe(false);
  });

  it("a new device: chosen type, company defaults, a placeholder name the check lists", () => {
    const p = sample("weld-fixture-actions");
    const def = [...library.blocks.values()].find((d) => d.type === "pneumatic_cylinder")!;
    const r = insertDevice(p, def, config, "ClampR");
    expect(isUntitledDevice(r.id)).toBe(true);
    expect(r.project.blocks.map((b) => b.id).indexOf(r.id)).toBe(p.blocks.map((b) => b.id).indexOf("ClampR") + 1);
    expect(validateProject(r.project, library, config, APP).some((i) => i.message.includes("without a name"))).toBe(true);
  });

  it("device table column widths are kept in the file", () => {
    const p = sample("weld-fixture-actions");
    p.view = { deviceTable: { widths: { requires: 420 } } };
    expect(projectFromYaml(projectToYaml(p)).view).toEqual({ deviceTable: { widths: { requires: 420 } } });
  });
});

describe("Device table: conditions edited in the side panel are still shown (00.24.02)", () => {
  it("a condition with a position test is shown as text, flagged as side-panel only", () => {
    const p = sample("tackup-swing-arms");
    const b = p.blocks.find((x) => x.id === "SwingArmL")!;
    b.interlocks[0]!.requires = { all: [{ block: "Carriage3", is: "stopped" }, { block: "Carriage3", position: { below: 2500 } }] };
    const r = deviceRows(p, library).find((x) => x.block === "SwingArmL")!;
    expect(r.complex).toBe(true);
    expect(r.cells.requires).toMatch(/Carriage3 is stopped AND Carriage3 position < 2500 mm/);
  });
});
