import { z } from "zod";
import { RangeInput } from "./time.js";

/**
 * Block definition: one YAML file per block type and version,
 * stored in blocks/<type>/<type>.v<version>.block.yaml. See docs/block-guide.md.
 *
 * A block is a device (cylinder, servo, operator, transfer, process...). It has:
 * - named states (retracted, extended, moving...)
 * - actions (extend, move...) made of timed phases
 * - for every action, standard signals added automatically:
 *     <action>.started, <action>.done (moments) and the device busy while it runs
 * - optional extra moments inside an action (e.g. clear_for_motion at 70% of travel)
 * - physical I/O, for the I/O list and the bit chart
 */

export const Id = z
  .string()
  .regex(/^[a-z][a-z0-9_]*$/, "use lower_snake_case: letters, digits and _ , starting with a letter");

export const ParamKind = z.enum(["time", "fraction", "distance", "speed", "accel", "bool"]);
export type ParamKind = z.infer<typeof ParamKind>;

export const PARAM_UNITS: Record<ParamKind, string> = {
  time: "ms",
  fraction: "0-1",
  distance: "mm",
  speed: "mm/s",
  accel: "mm/s²",
  bool: "",
};

export const Param = z.strictObject({
  id: Id,
  kind: ParamKind,
  description: z.string(),
  /** Used only when the company config has no value. */
  default: z.union([RangeInput, z.boolean()]).optional(),
});

export const IoPoint = z.strictObject({
  id: Id,
  /** DI / DO: physical I/O. internal: a PLC bit with no wiring (a timer's EN / TT / DN), shown in the bit chart only. */
  direction: z.enum(["DI", "DO", "internal"]),
  description: z.string(),
  device: z.string().optional(),
});

/** When something happens inside an action. */
export const At = z.union([
  z.literal("start"),
  z.literal("end"),
  /** "<phase>.start" or "<phase>.end" */
  z.string().regex(/^[a-z][a-z0-9_]*\.(start|end)$/),
  /** Part way through a phase. fraction is a number 0-1 or a fraction param id. */
  z.strictObject({ phase: Id, fraction: z.union([z.number().min(0).max(1), Id]) }),
  /** A time after the action starts: ms or a time param id. */
  z.strictObject({ after: z.union([z.number().nonnegative(), Id]) }),
]);
export type At = z.infer<typeof At>;

export const Phase = z.union([
  z.strictObject({
    id: Id,
    /** A time param id, or a constant in ms. */
    duration: z.union([Id, z.number().nonnegative()]),
    description: z.string().optional(),
  }),
  z.strictObject({
    id: Id,
    /** Axis move to the action's target position. Time = distance / speed, with optional accel/decel. */
    move: z.strictObject({ speed: Id, accel: Id.optional() }),
    description: z.string().optional(),
  }),
]);
export type Phase = z.infer<typeof Phase>;

export const Action = z.strictObject({
  id: Id,
  description: z.string().optional(),
  /** The action needs a target position ("to:" in the step), e.g. a servo move. */
  needsTarget: z.boolean().default(false),
  /** States the device must be in to start. Starting from any other state is reported as a fault. */
  from: z.array(Id).optional(),
  /** State while the action runs. */
  during: Id.optional(),
  /** State when the action is done. */
  endState: Id.optional(),
  /**
   * When the action is already satisfied and completes at once (no time):
   * inEndState - the device is already in endState (e.g. extend when already extended)
   * atTarget   - an axis is already at the target position
   * never      - always runs (default; e.g. a process or an operator action)
   */
  skipWhen: z.enum(["never", "inEndState", "atTarget"]).default("never"),
  /** Timed phases. None for a stop or reset action, which acts at once. */
  phases: z.array(Phase).default([]),
  /**
   * This action stops another action of the same device while it runs (like dropping a timer's IN).
   * It acts at once, without waiting for the device. The stopped action's step finishes; its done moment does not happen.
   */
  stops: Id.optional(),
  /** This action resets another action: clears its kept elapsed time (RTO) and goes to endState. Acts at once. */
  resets: Id.optional(),
  /**
   * A bool param: when it is on, stopping this action keeps the time it has run (RTO), and the next start
   * carries on from there until a reset. When off (TON), a stop clears it.
   */
  retainWhen: Id.optional(),
  /** Extra moments other steps can wait for, e.g. clear_for_motion. */
  events: z.array(z.strictObject({ id: Id, at: At, description: z.string().optional() })).default([]),
  io: z.array(z.strictObject({ io: Id, value: z.boolean(), at: At })).default([]),
});
export type Action = z.infer<typeof Action>;

/** Which actions a rung-style "IN when / reset when" drives (timers, processes, manual operations). */
export const Drive = z.strictObject({ run: Id, stop: Id, reset: Id.optional() });

export const BlockDefinition = z.strictObject({
  schema: z.literal("ats-block/2"),
  type: Id,
  version: z.number().int().min(1),
  name: z.string(),
  category: z.enum(["Motion", "Transfer", "Operator", "Process", "Sensor", "Other"]),
  description: z.string(),
  states: z.array(Id).min(1),
  initialState: Id,
  /** The device has a position (servo axis, shuttle by distance). Steps can test it: position below / above. */
  axis: z.strictObject({ unit: z.literal("mm") }).optional(),
  params: z.array(Param).default([]),
  io: z.array(IoPoint).default([]),
  actions: z.array(Action).min(1),
  /** The block can be driven like a ladder rung: its devices may have "IN when" and "reset when" conditions. */
  drive: Drive.optional(),
  migrateFrom: z
    .strictObject({
      version: z.number().int().min(1),
      renameParams: z.record(z.string(), Id).default({}),
      renameActions: z.record(z.string(), Id).default({}),
      notes: z.string().optional(),
    })
    .optional(),
});
export type BlockDefinition = z.infer<typeof BlockDefinition>;

export function blockKey(type: string, version: number): string {
  return `${type}@${version}`;
}

/** Standard moments every action has, in addition to its own events. */
export const STANDARD_ACTION_EVENTS = ["started", "done"] as const;
