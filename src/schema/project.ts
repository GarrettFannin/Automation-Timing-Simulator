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
const StepId = z.string().regex(/^[A-Za-z][A-Za-z0-9_]*$/, "letters, digits and _ , starting with a letter");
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
  /**
   * Rung-style drive, for blocks that offer it (timers): while this is true the run action runs (IN);
   * when it turns false the device is stopped (TON clears, RTO keeps its time).
   */
  inWhen: Condition.optional(),
  /** Rung-style reset: whenever this is true the device is reset. */
  resetWhen: Condition.optional(),
  /** The subsystem that owns this device (optional: by default, the one whose steps command it). */
  subsystem: z
    .string()
    .regex(/^[A-Za-z][A-Za-z0-9_]*$/, "a subsystem id")
    .optional(),
  /**
   * Shared by several subsystems (a robot serving two stations, one camera for both sides): steps of any subsystem
   * may command it; it does one task at a time, first come first served. `subsystem` is where it is drawn first.
   */
  shared: z.boolean().optional(),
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
    /**
     * How long this action takes in this step (min / typ / max), for actions that take a set time (one timed phase):
     * a robot task, a timed process. Replaces the device's own time value for this call only.
     */
    time: RangeInput.optional(),
    /** What the action does here, in words ("pick outers at Pitch 2"), shown on the step and in the timing chart. */
    label: z.string().optional(),
  }),
]);
export type ActionCall = z.infer<typeof ActionCall>;

const SubsystemId = z.string().regex(/^[A-Za-z][A-Za-z0-9_]*$/, "letters, digits and _ , starting with a letter");
/** A buffer id, or { buffer, count } to hand over several parts at once. */
export const Handoff = z.union([SubsystemId, z.strictObject({ buffer: SubsystemId, count: z.number().int().min(1).max(100) })]);
export type Handoff = z.infer<typeof Handoff>;
export const handoff = (h: Handoff) => (typeof h === "string" ? { buffer: h, count: 1 } : h);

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
  /** This step finishes a part (true = 1 part, or how many parts it finishes at once). A cycle may have several. */
  partComplete: z.union([z.literal(true), z.number().int().min(1).max(100)]).optional(),
  /** A workpiece first enters the machine at this step (true = 1, or how many enter at once). */
  partLoaded: z.union([z.literal(true), z.number().int().min(1).max(100)]).optional(),
  /** The subsystem this step belongs to (machines with subsystems: every step names one). */
  subsystem: SubsystemId.optional(),
  /** Part handoff in: the step cannot start until the buffer holds the part(s); it takes them as it starts. */
  takesFrom: Handoff.optional(),
  /** Part handoff out: the step cannot start until the buffer has room; the part(s) go in when the step is done. */
  putsInto: Handoff.optional(),
});
export type Step = z.infer<typeof Step>;

/**
 * A subsystem: a sequence of steps that runs its own cycles at the same time as the others (a station, a robot
 * cell...). It owns the devices its steps command; other subsystems may only read them.
 */
export const Subsystem = z.strictObject({
  id: SubsystemId,
  name: z.string().optional(),
  /** When this subsystem's next cycle may start (default: the machine's simulation.nextCycleStarts). */
  nextCycleStarts: z.enum(["afterCycle", "free"]).optional(),
  /** The step that completes this subsystem's cycle (default: its last step). */
  cycleCompleteStep: StepId.optional(),
  notes: z.string().optional(),
  /** Position on the machine overview. */
  layout: XY.optional(),
});
export type Subsystem = z.infer<typeof Subsystem>;

/** A place parts wait between subsystems: a conveyor, a nest, a turntable position. */
export const Buffer = z.strictObject({
  id: SubsystemId,
  name: z.string().optional(),
  /** How many parts it holds. */
  capacity: z.number().int().min(1).max(1000),
  /** Parts in it at the start of the simulation. */
  initial: z.number().int().min(0).max(1000).default(0),
  notes: z.string().optional(),
  layout: XY.optional(),
});
export type Buffer = z.infer<typeof Buffer>;

const ProjectFileShape = z.strictObject({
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
      /** How long to run: a number of cycles OR a number of parts, not both (default 12 parts). */
      cycles: z.number().int().min(1).max(500).optional(),
      parts: z.number().int().min(1).max(5000).optional(),
      /**
       * When the next cycle may start its first step.
       * afterCycle: once the cycle-complete step is done for the previous cycle (one cycle at a time).
       * free: as soon as the first step's own conditions allow, so cycles overlap (default for files before 00.10.00).
       */
      nextCycleStarts: z.enum(["afterCycle", "free"]).default("free"),
      /** The step that completes a cycle (default: the last step). Repeat goes from here back to the start. */
      cycleCompleteStep: StepId.optional(),
      /**
       * What a condition on another subsystem's step means (machines with subsystems).
       * newest (default): that subsystem's newest cycle. samePart: the cycle of that subsystem working on the same
       * part, followed through the buffers (one part per cycle, in order), so subsystems may work ahead or behind.
       */
      crossSubsystem: z.enum(["newest", "samePart"]).optional(),
    })
    .refine((s) => s.cycles === undefined || s.parts === undefined, "give cycles or parts, not both")
    .default({ nextCycleStarts: "free" }),
  blocks: z.array(BlockInstance),
  /** Named logic (AND / OR / NOT of device states and positions), usable in steps, interlocks and rules. */
  signals: z.record(z.string().regex(/^[A-Za-z][A-Za-z0-9_]*$/, "letters, digits and _"), Condition).default({}),
  /** Subsystems that run at the same time, each with its own steps and cycles. Empty: one sequence. */
  subsystems: z.array(Subsystem).default([]),
  /** Buffers between subsystems (part handoff). */
  buffers: z.array(Buffer).default([]),
  steps: z.array(Step).min(1),
  /** Things that must never happen (collisions). Checked continuously during the simulation. */
  rules: z.array(z.strictObject({ name: z.string(), never: Condition, notes: z.string().optional() })).default([]),
  /** Editor only: where signal and rule boxes sit on the device diagram. Has no effect on results. */
  diagram: z
    .strictObject({
      signals: z.record(z.string(), XY).default({}),
      rules: z.record(z.string(), XY).default({}),
    })
    .optional(),
  /** Editor only (since 00.23.00): how the file is shown. Has no effect on results. */
  view: z
    .strictObject({
      /** Step table column widths the user set, px, by column (step, startsWhen, device, ...). */
      stepTable: z.strictObject({ widths: z.record(z.string(), z.number().min(30).max(1200)) }).optional(),
      /** Device table column widths (since 00.24.00). */
      deviceTable: z.strictObject({ widths: z.record(z.string(), z.number().min(30).max(1200)) }).optional(),
    })
    .optional(),
});
/**
 * Files from before 00.10.00 marked the part's end with simulation.partDoneStep. It is read as partComplete on that
 * step, so they give the same results. (With neither, the last step counts as one part, as before.)
 */
export function migrateProject(v: unknown): unknown {
  if (!v || typeof v !== "object") return v;
  const p = v as { savedWith?: unknown; simulation?: Record<string, unknown>; steps?: Record<string, unknown>[] };
  if (!Array.isArray(p.steps) || p.steps.length === 0) return v;
  const partDoneStep = p.simulation?.partDoneStep;
  if (partDoneStep === undefined) return v;
  const steps = p.steps.map((s) => ({ ...s }));
  const target = steps.find((s) => s.id === partDoneStep);
  if (target && !steps.some((s) => "partComplete" in s)) target.partComplete = true;
  const simulation = { ...(p.simulation ?? {}) };
  delete simulation.partDoneStep;
  return { ...p, steps, simulation };
}

export const ProjectFile = z.preprocess(migrateProject, ProjectFileShape);
export type ProjectFile = z.infer<typeof ProjectFileShape>;
