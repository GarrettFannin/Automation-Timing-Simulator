import { z } from "zod";
import { RangeInput } from "./time.js";
import { PlcSettings } from "./config.js";
import { Condition } from "./condition.js";

/**
 * Project file: one machine, saved as <name>.atsproj.yaml. See docs/file-format.md.
 *
 * - blocks: the devices on the machine, each storing all its values in full
 * - steps: what the machine does for each part, in order, with start conditions
 * - simulation: how many parts to run to reach steady state
 */

const BlockId = z.string().regex(/^[A-Za-z][A-Za-z0-9_]*$/, "letters, digits and _ , starting with a letter");
const StepId = z.string().regex(/^[a-z][a-z0-9_]*$/, "lower_snake_case");
const XY = z.strictObject({ x: z.number(), y: z.number() });

export const BlockInstance = z.strictObject({
  id: BlockId,
  /** Block type and version, e.g. pneumatic_cylinder@1 */
  type: z.string().regex(/^[a-z][a-z0-9_]*@\d+$/, 'use "type@version", e.g. pneumatic_cylinder@1'),
  label: z.string().optional(),
  /** Every parameter value, written in full when the block is placed. */
  params: z.record(z.string(), z.union([RangeInput, z.boolean()])).default({}),
  /** State at the start of the simulation (default: the block's initial state). */
  initialState: z.string().optional(),
  /** Axis blocks: named positions in mm, used as move targets. */
  positions: z.record(z.string(), z.number()).default({}),
  /** Axis blocks: position at the start of the simulation, mm or a named position. */
  startPosition: z.union([z.number(), z.string()]).optional(),
  /**
   * Hardware / device-level interlocks: an action is held (or faults) while its condition is false,
   * whatever step commands it. Conditions may only test device states, positions and signals.
   */
  interlocks: z
    .array(
      z.preprocess(
        // before 00.09.00 this was "entering" (moves crossing into the zone); read it as whenTarget
        (v) => {
          if (v && typeof v === "object" && "entering" in v && !("whenTarget" in v)) {
            const { entering, ...rest } = v as Record<string, unknown>;
            return { ...rest, whenTarget: entering };
          }
          return v;
        },
        z.strictObject({
          action: z.string().regex(/^[a-z][a-z0-9_]*$/),
          requires: Condition,
          /** Axis moves only: the interlock applies only to moves whose target is in this range (mm). */
          whenTarget: z
            .strictObject({ above: z.number().optional(), below: z.number().optional() })
            .refine((p) => p.above !== undefined || p.below !== undefined, "give above and/or below")
            .optional(),
          /** wait (default): the action is held until the condition is true. fault: the simulation stops with a fault. */
          onBlocked: z.enum(["wait", "fault"]).default("wait"),
          name: z.string().optional(),
        }),
      ),
    )
    .default([]),
  layout: XY.optional(),
  notes: z.string().optional(),
});
export type BlockInstance = z.infer<typeof BlockInstance>;

/** "Block.action", or the long form with a target and/or its own start condition inside the step. */
export const ActionCall = z.union([
  z.string().regex(/^[A-Za-z][A-Za-z0-9_]*\.[a-z][a-z0-9_]*$/, 'use "Block.action", e.g. Clamp.extend'),
  z.strictObject({
    do: z.string().regex(/^[A-Za-z][A-Za-z0-9_]*\.[a-z][a-z0-9_]*$/, 'use "Block.action"'),
    /** Target for moves: a named position of the block or a number in mm. */
    to: z.union([z.string(), z.number()]).optional(),
    /** Start this action only when this is true (after the step has started), e.g. at another action's clear_for_motion. */
    startWhen: Condition.optional(),
  }),
]);
export type ActionCall = z.infer<typeof ActionCall>;

export const Step = z.strictObject({
  id: StepId,
  name: z.string().optional(),
  /**
   * When this step may start. If left out: when the previous step in the list is done (for the first step:
   * when the first step is done for the part ahead). Two rules always apply as well:
   * a step finishes one part before starting the next, and a step never starts before the
   * step listed above it has started for the same part.
   */
  startWhen: Condition.optional(),
  actions: z.array(ActionCall).default([]),
  /** When the step counts as complete. If left out: when all its actions are done. */
  completesWhen: Condition.optional(),
  notes: z.string().optional(),
  /** Position on the editor's step chart. */
  layout: XY.optional(),
});
export type Step = z.infer<typeof Step>;

export const ProjectFile = z.strictObject({
  format: z.literal("ats-project"),
  formatVersion: z.literal(1),
  /** App version that last saved the file, "00.00.00". */
  savedWith: z.string(),
  name: z.string(),
  description: z.string().optional(),
  /** PLC timing for this machine, copied from the company defaults when the project is created. */
  plc: PlcSettings.default({}),
  simulation: z
    .strictObject({
      /** Parts to simulate. Steady state normally settles after a few. */
      parts: z.number().int().min(2).max(500).default(12),
      /** The step whose completion counts as a finished part (default: the last step). */
      partDoneStep: StepId.optional(),
    })
    .default({ parts: 12 }),
  blocks: z.array(BlockInstance),
  /** Named logic (AND / OR / NOT of device states and positions), usable in steps, interlocks and rules. */
  signals: z.record(z.string().regex(/^[A-Za-z][A-Za-z0-9_]*$/, "letters, digits and _"), Condition).default({}),
  steps: z.array(Step).min(1),
  /** Things that must never happen (collisions). Checked continuously during the simulation. */
  rules: z
    .array(z.strictObject({ name: z.string(), never: Condition, notes: z.string().optional() }))
    .default([]),
  /** Editor only: where signal and rule boxes sit on the device diagram. Has no effect on results. */
  diagram: z
    .strictObject({
      signals: z.record(z.string(), XY).default({}),
      rules: z.record(z.string(), XY).default({}),
    })
    .optional(),
});
export type ProjectFile = z.infer<typeof ProjectFile>;
