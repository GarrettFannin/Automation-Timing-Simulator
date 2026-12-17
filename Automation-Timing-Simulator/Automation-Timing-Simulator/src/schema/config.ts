import { z } from "zod";
import { TimeRangeInput } from "./time.js";

/**
 * Company default values: config/defaults.yaml.
 * Used only when a block is placed (its values are then written into the project in full),
 * or when someone runs fill-defaults / find-replace --set default. Changing this file never changes a project.
 */
export const PlcSettings = z.strictObject({
  /** Time for one PLC scan. */
  scanTime: TimeRangeInput.optional(),
  /** Delay from a field input changing to the PLC seeing it (input module filter / update). */
  inputDelay: TimeRangeInput.optional(),
  /** Delay from the PLC setting an output to the output physically switching. */
  outputDelay: TimeRangeInput.optional(),
});

export const DefaultsFile = z.strictObject({
  format: z.literal("ats-config"),
  formatVersion: z.literal(1),
  description: z.string().optional(),
  plc: PlcSettings.default({}),
  /** Per block type: param id -> value. */
  blocks: z.record(z.string(), z.record(z.string(), z.union([TimeRangeInput, z.boolean()]))).default({}),
});
export type DefaultsFile = z.infer<typeof DefaultsFile>;
