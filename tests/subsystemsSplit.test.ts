import { describe, expect, it } from "vitest";
import { checkLogic } from "../src/analysis/logic.js";
import { mirrorSubsystem } from "../src/edit/clipboard.js";
import { deviceUsers, partOffsets } from "../src/engine/cycle.js";
import { buildModel } from "../src/engine/model.js";
import { steadyState } from "../src/engine/results.js";
import { simulate } from "../src/engine/simulate.js";
import { stepTimings } from "../src/engine/waits.js";
import { validateProject } from "../src/validateProject.js";
import { APP, config, library, projectFromYaml, sample } from "./helpers.js";

const errors = (p: ReturnType<typeof projectFromYaml>) => validateProject(p, library, config, APP).filter((i) => i.severity === "error");

/** Two stations fed by a handler: the handler drops a part, the station works it, the handler picks it up. */
const yaml = (cross: string, shared = "", extra = "") => `
format: ats-project
formatVersion: 1
savedWith: "${APP}"
name: split
plc: { scanTime: 1, inputDelay: 0, outputDelay: 0 }
simulation: { cycles: 12, nextCycleStarts: free${cross} }
subsystems:
  - { id: Handler, nextCycleStarts: free, cycleCompleteStep: H_home }
  - { id: Station, nextCycleStarts: afterCycle, cycleCompleteStep: S_release }
buffers:
  - { id: InFixture, capacity: 1 }
  - { id: Done, capacity: 1 }
blocks:
  - { id: H, type: robot@1, params: { task_time: 1000 }, subsystem: Handler }
  - { id: S, type: robot@1, params: { task_time: 1000 }, subsystem: Station${shared} }
steps:
  - { id: H_drop, subsystem: Handler, startWhen: { step: H_pick, is: done, part: previous }, actions: [{ do: H.move, time: 2000 }], putsInto: InFixture, partLoaded: true }
  - { id: H_wait, subsystem: Handler, startWhen: { step: H_drop, is: done }, actions: [{ do: H.move, time: 1000 }] }
  - { id: H_pick, subsystem: Handler, startWhen: { all: [ { step: H_wait, is: done }, { step: S_release, is: done } ] }, actions: [{ do: H.move, time: 2000 }], takesFrom: Done }
  - { id: H_home, subsystem: Handler, startWhen: { step: H_pick, is: done }, actions: [{ do: H.move, time: 3000 }], partComplete: true }
  - { id: S_clamp, subsystem: Station, takesFrom: InFixture, actions: [{ do: S.move, time: 1000 }] }
  - { id: S_weld, subsystem: Station, startWhen: { step: S_clamp, is: done }, actions: [{ do: S.work, time: 10000 }] }
  - { id: S_release, subsystem: Station, startWhen: { step: S_weld, is: done }, actions: [{ do: S.move, time: 1000 }], putsInto: Done }
${extra}`;

describe("Conditions on another subsystem: the same part (crossSubsystem: samePart)", () => {
  it("follows the part through the buffers: handler waits for this part's weld, cycle = drop + clamp + weld + release + pick + home", () => {
    const p = projectFromYaml(yaml(", crossSubsystem: samePart"));
    expect(errors(p)).toEqual([]);
    const r = simulate(buildModel(p, library, "typ"));
    expect(r.status).toBe("ok");
    // drop 2 + clamp 1 + weld 10 + release 1 + pick 2 + home 3 (the handler is one device) = 19 s
    expect(steadyState(r)!.cycleMs / 1000).toBeCloseTo(19, 1);
    // every handler pick follows the release of the same part
    for (let k = 0; k < 10; k++) {
      const pick = r.steps.find((s) => s.step === "H_pick" && s.part === k)!;
      const rel = r.steps.find((s) => s.step === "S_release" && s.part === k)!;
      expect(pick.startedAt!).toBeGreaterThanOrEqual(rel.doneAt!);
    }
  });

  it("the waits table reads the other subsystem's step for the same part", () => {
    const p = projectFromYaml(yaml(", crossSubsystem: samePart"));
    const t = stepTimings(p, simulate(buildModel(p, library, "typ")));
    expect(t.get("H_pick")!.waitedFor).toContain("S_release");
  });

  it("offsets: a buffer that starts with parts puts its filler that many parts ahead", () => {
    const p = projectFromYaml(
      yaml(", crossSubsystem: samePart").replace("- { id: InFixture, capacity: 1 }", "- { id: InFixture, capacity: 3, initial: 2 }"),
    );
    const off = partOffsets(p);
    // Handler is final (part complete): 0. Station takes from InFixture (2 at start) filled by Handler: Handler = Station + 2
    expect(off).toEqual([0, -2]);
  });

  it("the default (newest cycle) is unchanged", () => {
    const p = projectFromYaml(yaml(""));
    expect(p.simulation.crossSubsystem).toBeUndefined();
    const r = simulate(buildModel(p, library, "typ"));
    expect(r.status).toBe("ok");
  });

  it("the handler / station loop with empty buffers is not a deadlock when the handler drops before it picks", () => {
    const p = projectFromYaml(yaml(", crossSubsystem: samePart"));
    expect(checkLogic(p, library).filter((f) => f.kind === "deadlock")).toEqual([]);
    // the station picking up before it puts down: a real deadlock
    const bad = projectFromYaml(
      yaml(", crossSubsystem: samePart")
        .replace(
          "startWhen: { step: H_pick, is: done, part: previous }, actions: [{ do: H.move, time: 2000 }], putsInto: InFixture",
          "startWhen: { step: H_pick, is: done }, actions: [{ do: H.move, time: 2000 }], putsInto: InFixture",
        )
        .replace("{ all: [ { step: H_wait, is: done }, { step: S_release, is: done } ] }", "{ step: S_release, is: done }"),
    );
    expect(checkLogic(bad, library).filter((f) => f.kind === "deadlock").length).toBe(1);
  });
});

describe("Shared devices", () => {
  const extra = `  - { id: H_check, subsystem: Handler, startWhen: { step: H_home, is: done }, actions: [{ do: S.work, time: 500 }] }\n`;
  it("a device commanded by two subsystems is an error unless it is marked Shared", () => {
    expect(errors(projectFromYaml(yaml(", crossSubsystem: samePart", "", extra))).length).toBeGreaterThan(0);
    const p = projectFromYaml(yaml(", crossSubsystem: samePart", ", shared: true", extra));
    expect(errors(p)).toEqual([]);
    expect([...deviceUsers(p).get("S")!].sort()).toEqual(["Handler", "Station"]);
    const r = simulate(buildModel(p, library, "typ"));
    expect(r.status).toBe("ok");
    // one task at a time: no two actions of S overlap
    const acts = r.actions.filter((a) => a.block === "S").sort((a, b) => a.startedAt - b.startedAt);
    expect(acts.some((a) => a.step === "H_check")).toBe(true);
    for (let i = 1; i < acts.length; i++) expect(acts[i]!.startedAt).toBeGreaterThanOrEqual(acts[i - 1]!.doneAt);
  });
  it("warns when a device is marked Shared but only one subsystem commands it", () => {
    const p = projectFromYaml(yaml(", crossSubsystem: samePart", ", shared: true"));
    expect(validateProject(p, library, config, APP).some((i) => i.severity === "warning" && i.message.includes("marked Shared"))).toBe(
      true,
    );
  });
});

describe("TMH mast cell split into subsystems", () => {
  it("gives the same 118.2 s per kit as the one-sequence sample", () => {
    const p = sample("tmh-mast-cell-subsystems");
    expect(errors(p)).toEqual([]);
    expect(checkLogic(p, library)).toEqual([]);
    const r = simulate(buildModel(p, library, "typ"));
    expect(r.status).toBe("ok");
    expect(steadyState(r)!.cycleMs / 1000).toBeCloseTo(118.2, 1);
  });
  it("and 105.4 s with the program changes", () => {
    const p = sample("tmh-mast-cell-subsystems-program-changes");
    expect(errors(p)).toEqual([]);
    expect(steadyState(simulate(buildModel(p, library, "typ")))!.cycleMs / 1000).toBeCloseTo(105.4, 1);
  });
  it("needs the same-part links: with newest-cycle links it gets stuck", () => {
    const p = sample("tmh-mast-cell-subsystems");
    delete p.simulation.crossSubsystem;
    expect(simulate(buildModel(p, library, "typ")).status).not.toBe("ok");
  });
  it("mirrors the LH station into the RH one (LH -> RH)", () => {
    const p = sample("tmh-mast-cell-subsystems");
    const rh = p.steps.filter((s) => s.subsystem === "StationRH").map((s) => s.id);
    const cut = {
      ...p,
      subsystems: p.subsystems.filter((s) => s.id !== "StationRH"),
      steps: p.steps.filter((s) => s.subsystem !== "StationRH"),
      blocks: p.blocks.filter((b) => b.subsystem !== "StationRH"),
      buffers: p.buffers.filter((b) => !b.id.startsWith("RH_")),
    };
    const m = mirrorSubsystem(cut, "StationLH", "LH", "RH")!;
    expect(m.subsystem).toBe("StationRH");
    expect(
      m.project.steps
        .filter((s) => s.subsystem === "StationRH")
        .map((s) => s.id)
        .sort(),
    ).toEqual([...rh].sort());
    expect(m.project.blocks.map((b) => b.id)).toEqual(expect.arrayContaining(["Fixture_RH", "Weld_RH"]));
    expect(m.project.buffers.map((b) => b.id)).toEqual(expect.arrayContaining(["RH_rail", "RH_welded"]));
    expect(m.project.steps.find((s) => s.id === "RH_clamp")!.takesFrom).toBe("RH_rail");
    expect(m.project.subsystems.find((s) => s.id === "StationRH")!.cycleCompleteStep).toBe("RH_release");
    expect(m.project.subsystems.find((s) => s.id === "StationRH")!.name).toBe("RH weld station");
  });
});
