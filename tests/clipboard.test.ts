import { describe, expect, it } from "vitest";
import { copyBlocks, copySteps, cutBlocks, cutSteps, deleteSubsystem, paste } from "../src/edit/clipboard.js";
import { validateProject } from "../src/validateProject.js";
import { APP, config, library, sample } from "./helpers.js";

const errors = (p: Parameters<typeof validateProject>[0]) => validateProject(p, library, config, APP).filter((i) => i.severity === "error").map((i) => i.message);

describe("copy, cut and paste", () => {
  it("copies steps with new ids; references between the copies follow", () => {
    const p = sample("tackup-swing-arms");
    const ids = p.steps.slice(0, 2).map((s) => s.id);
    const r = paste(p, copySteps(p, ids), undefined);
    expect(r.project.steps).toHaveLength(p.steps.length + 2);
    expect(r.ids.every((id) => !ids.includes(id))).toBe(true);
    expect(errors(r.project)).toEqual([]);
  });

  it("moves steps to another subsystem with cut and paste, keeping their ids, and their devices go with them", () => {
    const p = sample("weld-line");
    const cut = cutSteps(p, ["pick", "out"])!;
    expect(cut.project.steps.some((s) => s.id === "pick")).toBe(false);
    const r = paste(cut.project, cut.clip, "Weld");
    expect(r.ids).toEqual(["pick", "out"]);
    expect(r.project.steps.filter((s) => s.subsystem === "Weld").map((s) => s.id)).toEqual(["take_part", "weld", "release", "pick", "out"]);
    expect(r.movedDevices).toEqual(["Robot"]);
    expect(r.project.blocks.find((b) => b.id === "Robot")!.subsystem).toBe("Weld");
    // Unload has no steps left: the only problem until it is deleted
    expect(errors(r.project)).toEqual(['subsystem "Unload" has no steps']);
  });

  it("refuses to cut every step", () => {
    const p = sample("clamp-slide");
    expect(cutSteps(p, p.steps.map((s) => s.id))).toBeUndefined();
  });

  it("copies devices next to the originals with new ids, and gives them to the subsystem pasted into", () => {
    const p = sample("weld-line");
    const r = paste(p, copyBlocks(p, ["Pusher"]), "Unload");
    expect(r.ids).toEqual(["Pusher_2"]);
    expect(r.project.blocks.at(-1)!.subsystem).toBe("Unload");
    const again = paste(r.project, copyBlocks(r.project, ["Pusher_2"]), undefined);
    expect(again.ids).toEqual(["Pusher_3"]);
  });

  it("moves a device to another subsystem with cut and paste", () => {
    const p = sample("weld-line");
    const cut = cutBlocks(p, ["WeldTimer"])!;
    const r = paste(cut.project, cut.clip, "Unload");
    expect(r.ids).toEqual(["WeldTimer"]);
    expect(r.project.blocks.find((b) => b.id === "WeldTimer")!.subsystem).toBe("Unload");
    // the weld cell's steps still command it: the check says so
    expect(errors(r.project).some((m) => m.startsWith("WeldTimer belongs to Unload, but step"))).toBe(true);
  });
});

describe("deleting a subsystem", () => {
  it("moves its steps to another subsystem", () => {
    const p = sample("weld-line");
    const r = deleteSubsystem(p, "Unload", { moveTo: "Weld" });
    if (!("project" in r)) throw new Error(r.refused);
    expect(r.project.subsystems.map((x) => x.id)).toEqual(["Load", "Weld"]);
    expect(r.project.steps.filter((s) => s.subsystem === "Weld").map((s) => s.id)).toEqual(["take_part", "weld", "release", "pick", "out"]);
    expect(r.project.blocks.find((b) => b.id === "Robot")!.subsystem).toBe("Weld");
  });

  it("deletes it with its steps", () => {
    const p = sample("weld-line");
    const r = deleteSubsystem(p, "Unload", { deleteSteps: true });
    if (!("project" in r)) throw new Error(r.refused);
    expect(r.project.steps.some((s) => s.subsystem === "Unload")).toBe(false);
    expect(r.project.blocks.find((b) => b.id === "Robot")!.subsystem).toBeUndefined();
  });

  it("turns the last subsystem back into one sequence", () => {
    let p = sample("weld-line");
    for (const id of ["Load", "Unload"]) {
      const r = deleteSubsystem(p, id, { moveTo: "Weld" });
      if (!("project" in r)) throw new Error(r.refused);
      p = r.project;
    }
    expect("refused" in deleteSubsystem(p, "Weld", { deleteSteps: true })).toBe(true);
    const r = deleteSubsystem(p, "Weld", { oneSequence: true });
    if (!("project" in r)) throw new Error(r.refused);
    expect(r.project.subsystems).toEqual([]);
    expect(r.project.steps.every((s) => s.subsystem === undefined)).toBe(true);
    expect(r.project.steps).toHaveLength(8);
  });
});
