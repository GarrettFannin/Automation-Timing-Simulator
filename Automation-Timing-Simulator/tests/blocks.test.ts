import { describe, expect, it } from "vitest";
import { BlockDefinition } from "../src/schema/block.js";
import { validateBlockDefinition } from "../src/validateBlock.js";
import { library } from "./helpers.js";

describe("installed block library", () => {
  it("loads every block definition without problems", () => {
    expect(library.issues).toEqual([]);
    expect([...library.blocks.keys()].sort()).toEqual([
      "and_gate@1",
      "on_delay_timer@1",
      "pneumatic_cylinder@1",
      "two_hand_start@1",
    ]);
  });
});

describe("block definition checks", () => {
  const base = {
    schema: "ats-block/1",
    type: "test_block",
    version: 1,
    name: "Test",
    category: "Other",
    description: "test",
    ports: {
      inputs: [
        { id: "go", kind: "trigger", description: "" },
        { id: "enable", kind: "status", description: "" },
      ],
      outputs: [
        { id: "done", kind: "event", description: "" },
        { id: "busy", kind: "status", description: "" },
      ],
    },
    params: [
      { id: "run_time", kind: "time", description: "" },
      { id: "point", kind: "fraction", description: "" },
    ],
    behavior: {
      kind: "sequence",
      actions: [
        {
          id: "run",
          startOn: "go",
          steps: [{ id: "work", duration: "run_time" }],
          emit: [{ output: "done", at: "end" }],
          set: [{ output: "busy", value: true, at: "start" }],
        },
      ],
    },
  };
  const check = (changes: (b: any) => void) => {
    const raw = structuredClone(base);
    changes(raw);
    return validateBlockDefinition(BlockDefinition.parse(raw), "test").map((i) => i.message);
  };

  it("accepts a correct definition", () => {
    expect(check(() => {})).toEqual([]);
  });

  it("catches a step whose duration is not a time param", () => {
    expect(check((b) => (b.behavior.actions[0].steps[0].duration = "point"))).toEqual([
      'param "point" must be kind "time" (it is "fraction")',
    ]);
  });

  it("catches a status input used without .rise / .fall", () => {
    expect(check((b) => (b.behavior.actions[0].startOn = "enable"))).toEqual([
      '"enable" is a status input; use "enable.rise" or "enable.fall"',
    ]);
  });

  it("catches emit on a status output and set on an event output", () => {
    const messages = check((b) => {
      b.behavior.actions[0].emit = [{ output: "busy", at: "end" }];
      b.behavior.actions[0].set = [{ output: "done", value: true, at: "end" }];
    });
    expect(messages).toContain('"busy" is a status output; use set: instead of emit:');
    expect(messages).toContain('"done" is an event output; use emit: instead of set:');
  });

  it("catches a reference to a step that does not exist", () => {
    expect(check((b) => (b.behavior.actions[0].emit[0].at = { step: "nope", fraction: 0.5 }))).toEqual([
      'step "nope" is not a step of action "run"',
    ]);
  });

  it("rejects ids that are not lower_snake_case", () => {
    const raw = structuredClone(base) as any;
    raw.ports.inputs[0].id = "Go Now";
    expect(BlockDefinition.safeParse(raw).success).toBe(false);
  });
});
