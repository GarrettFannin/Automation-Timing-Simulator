import { z } from "zod";
import { TimeRangeInput } from "./time.js";
import { PlcSettings } from "./config.js";

/**
 * Project file: one machine simulation, saved as <name>.atsproj.yaml.
 * Human-readable YAML; see docs/file-format.md for an annotated example.
 */

/** "Block.output", or the special source "sim.start" (the moment the simulation starts). */
const SourceRef = z.string().regex(/^([A-Za-z][A-Za-z0-9_]*\.[a-z][a-z0-9_]*|sim\.start)$/, 'use "BlockId.output"');

export const Connection = z.union([
  SourceRef,
  z.strictObject({
    from: SourceRef,
    /** Extra delay on this link, e.g. a mechanical settle time. */
    delay: TimeRangeInput.optional(),
  }),
]);
export type Connection = z.infer<typeof Connection>;

export const BlockInstance = z.strictObject({
  /** Unique name in this project, shown on the block and used in links. e.g. Clamp, Slide_2 */
  id: z.string().regex(/^[A-Za-z][A-Za-z0-9_]*$/, "letters, digits and _ , starting with a letter"),
  /** Block type and version, e.g. pneumatic_cylinder@1 */
  type: z.string().regex(/^[a-z][a-z0-9_]*@\d+$/, 'use "type@version", e.g. pneumatic_cylinder@1'),
  label: z.string().optional(),
  /** Only the values that differ from the defaults. */
  params: z.record(z.string(), z.union([TimeRangeInput, z.boolean()])).default({}),
  /** input id -> where it comes from */
  connect: z.record(z.string(), Connection).default({}),
  /** Extra one-off outputs at set times inside an action (manager's "outputs at a timestamp"). */
  timedOutputs: z
    .array(
      z.strictObject({
        id: z.string().regex(/^[a-z][a-z0-9_]*$/),
        action: z.string(),
        after: TimeRangeInput,
        description: z.string().optional(),
      }),
    )
    .default([]),
  /** Position on the editor canvas. */
  layout: z.strictObject({ x: z.number(), y: z.number() }).optional(),
  notes: z.string().optional(),
});
export type BlockInstance = z.infer<typeof BlockInstance>;

export const ProjectFile = z.strictObject({
  format: z.literal("ats-project"),
  formatVersion: z.literal(1),
  /** App version that last saved the file, "00.00.00". Older apps refuse newer files (revision differences allowed). */
  savedWith: z.string(),
  name: z.string(),
  description: z.string().optional(),
  plc: PlcSettings.default({}),
  /** Project-wide overrides of company defaults, same shape as config/defaults.yaml "blocks". */
  defaults: z.record(z.string(), z.record(z.string(), z.union([TimeRangeInput, z.boolean()]))).default({}),
  blocks: z.array(BlockInstance),
  cycle: z.strictObject({
    /** What starts the cycle, normally "sim.start". */
    start: SourceRef,
    /** The event or status that marks the cycle complete, e.g. "Press.done". */
    end: SourceRef,
  }),
});
export type ProjectFile = z.infer<typeof ProjectFile>;
