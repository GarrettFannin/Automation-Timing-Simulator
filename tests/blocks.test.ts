import { describe, expect, it } from "vitest";
import { BlockDefinition } from "../src/schema/block.js";
import { validateBlockDefinition } from "../src/validateBlock.js";
import { library } from "./helpers.js";

describe("installed block library", () => {
  it("loads every block definition without problems", () => {
    expect(library.issues).toEqual([]);
    expect([...library.blocks.keys()].sort()).toEqual([
      "manual_operation@1",
      "manual_operation@2",
      "pneumatic_cylinder@1",
      "robot@1",
      "servo_axis@1",
      "shuttle_transfer@1",
      "timed_process@1",
      "timed_process@2",
      "timer@1",
      "two_hand_start@1",
    ]);
  });
});

describe("block definition checks", () => {
  const base = {
    schema: "ats-block/2",
    type: "test_block",
    version: 1,
    name: "Test",
    category: "Other",
    description: "test",
    states: ["idle", "busy", "finished"],
    initialState: "idle",
    params: [
      { id: "run_time", kind: "time", description: "" },
      { id: "point", kind: "fraction", description: "" },
      { id: "speed", kind: "speed", description: "" },
    ],
    actions: [
      {
        id: "run",
        during: "busy",
        endState: "finished",
        phases: [{ id: "work", duration: "run_time" }],
        events: [{ id: "half", at: { phase: "work", fraction: "point" } }],
      },
    ],
  };
  const check = (changes: (b: any) => void) => {
    const raw = structuredClone(base) as any;
    changes(raw);
    return validateBlockDefinition(BlockDefinition.parse(raw), "test").map((i) => i.message);
  };

  it("accepts a correct definition", () => {
    expect(check(() => {})).toEqual([]);
  });

  it("catches a phase whose duration is not a time param", () => {
    expect(check((b) => (b.actions[0].phases[0].duration = "point"))).toEqual(['param "point" must be kind "time" (it is "fraction")']);
  });

  it("catches unknown states", () => {
    expect(check((b) => (b.actions[0].endState = "gone"))).toEqual(['"gone" is not one of states']);
    expect(check((b) => (b.initialState = "nowhere"))).toEqual(['"nowhere" is not one of states']);
  });

  it("catches a reference to a phase that does not exist", () => {
    expect(check((b) => (b.actions[0].events[0].at = { phase: "nope", fraction: 0.5 }))).toEqual([
      'phase "nope" is not a phase of action "run"',
    ]);
  });

  it("does not allow naming an event started or done (they are added automatically)", () => {
    expect(check((b) => (b.actions[0].events[0].id = "done"))).toEqual(['"done" is added automatically; pick another name']);
  });

  it("requires an axis and needsTarget for move phases", () => {
    const m = check((b) => (b.actions[0].phases = [{ id: "go", move: { speed: "speed" } }]));
    expect(m).toContain("a move phase needs the block to have an axis");
    expect(m).toContain("an action with a move phase must set needsTarget: true");
  });

  it("rejects ids that are not lower_snake_case", () => {
    const raw = structuredClone(base) as any;
    raw.actions[0].id = "Run Now";
    expect(BlockDefinition.safeParse(raw).success).toBe(false);
  });
});
