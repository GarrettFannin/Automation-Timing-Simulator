import { z } from "zod";
import { TimeRangeInput } from "./time.js";

/**
 * Function block definition: one YAML file per block type and version,
 * stored in blocks/<type>/<type>.v<version>.block.yaml.
 *
 * The editor draws the block, its connection points and its parameter panel from this file,
 * so adding a block needs no UI code. See docs/block-guide.md.
 */

const Id = z
  .string()
  .regex(/^[a-z][a-z0-9_]*$/, "use lower_snake_case: letters, digits and _ , starting with a letter");

export const InputPort = z.strictObject({
  id: Id,
  /** trigger: reacts to a moment (an event, or a status bit turning on/off). status: reads a bit's level. */
  kind: z.enum(["trigger", "status"]),
  description: z.string(),
  required: z.boolean().default(false),
});

export const OutputPort = z.strictObject({
  id: Id,
  /** event: a moment in time (e.g. clear_for_motion). status: a bit that is on or off (e.g. busy). */
  kind: z.enum(["event", "status"]),
  description: z.string(),
});

export const Param = z.strictObject({
  id: Id,
  /** time values are ms and may be a min/typ/max range. */
  kind: z.enum(["time", "fraction", "number", "bool"]),
  description: z.string(),
  unit: z.string().optional(),
  /** Used only when neither the project nor the company config gives a value. */
  default: z.union([TimeRangeInput, z.boolean()]).optional(),
});

export const IoPoint = z.strictObject({
  id: Id,
  /** DI = digital input to the PLC (sensor, switch). DO = digital output (solenoid, relay). */
  direction: z.enum(["DI", "DO"]),
  description: z.string(),
  /** Device type shown in the I/O list, e.g. "Solenoid valve", "Reed switch". */
  device: z.string().optional(),
});

/** When something happens inside an action. */
export const At = z.union([
  z.literal("start"),
  z.literal("end"),
  /** "<step>.start" or "<step>.end" */
  z.string().regex(/^[a-z][a-z0-9_]*\.(start|end)$/),
  /** Part way through a step, e.g. clear for motion at 70% of travel. fraction is a number or a param id. */
  z.strictObject({ step: Id, fraction: z.union([z.number().min(0).max(1), Id]) }),
  /** A fixed time after the action starts. after is ms or a param id. */
  z.strictObject({ after: z.union([z.number().nonnegative(), Id]) }),
]);
export type At = z.infer<typeof At>;

export const Step = z.strictObject({
  id: Id,
  /** A time param id, or a constant in ms. */
  duration: z.union([Id, z.number().nonnegative()]),
  description: z.string().optional(),
});

export const Action = z.strictObject({
  id: Id,
  /** Input that starts it: "<input>" for a trigger input, "<input>.rise" / "<input>.fall" for a status input. */
  startOn: z.string(),
  /** What happens if the start arrives while this block is already busy. */
  whenBusy: z.enum(["ignore", "fault", "restart"]).default("ignore"),
  steps: z.array(Step).min(1),
  emit: z.array(z.strictObject({ output: Id, at: At })).default([]),
  set: z.array(z.strictObject({ output: Id, value: z.boolean(), at: At })).default([]),
  io: z.array(z.strictObject({ io: Id, value: z.boolean(), at: At })).default([]),
});

export const SequenceBehavior = z.strictObject({
  kind: z.literal("sequence"),
  actions: z.array(Action).min(1),
  /** Inputs that stop any running action immediately. */
  abortOn: z.array(z.string()).default([]),
});

/** Logic implemented inside the engine (AND, OR, NOT). The definition only declares the ports. */
export const BuiltinBehavior = z.strictObject({
  kind: z.literal("builtin"),
  function: z.enum(["and", "or", "not"]),
});

export const BlockDefinition = z.strictObject({
  schema: z.literal("ats-block/1"),
  type: Id,
  version: z.number().int().min(1),
  name: z.string(),
  category: z.enum(["Motion", "Operator", "Logic", "Timing", "Sensor", "PLC", "Other"]),
  description: z.string(),
  ports: z.strictObject({
    inputs: z.array(InputPort).default([]),
    outputs: z.array(OutputPort).default([]),
  }),
  params: z.array(Param).default([]),
  io: z.array(IoPoint).default([]),
  behavior: z.discriminatedUnion("kind", [SequenceBehavior, BuiltinBehavior]),
  /** How to upgrade an instance saved with the previous version of this block. See docs/block-guide.md. */
  migrateFrom: z
    .strictObject({
      version: z.number().int().min(1),
      renameParams: z.record(z.string(), Id).default({}),
      renamePorts: z.record(z.string(), Id).default({}),
      notes: z.string().optional(),
    })
    .optional(),
});
export type BlockDefinition = z.infer<typeof BlockDefinition>;

export function blockKey(type: string, version: number): string {
  return `${type}@${version}`;
}
