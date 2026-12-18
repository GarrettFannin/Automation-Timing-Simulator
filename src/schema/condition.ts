import { z } from "zod";
import { RangeInput } from "./time.js";

/**
 * A condition used by steps (startWhen, completesWhen) and by actions inside a step (startWhen).
 *
 *   { all: [ ... ] }                                    every one true
 *   { any: [ ... ] }                                    at least one true
 *   { not: ... }
 *   { block: SwingArmL, is: retracted }                 a device is in a state
 *   { block: Carriage3, position: { below: 2500 } }     axis position (below / above, mm)
 *   { block: Carriage3, commanded: { below: 2500 } }    axis commanded position: the target of the move the PLC
 *                                                       last started (the start position before any move)
 *   { block: Carriage1, distance: { to: Carriage2, below: 300 } }
 *                                                       two axes: |Carriage1 - Carriage2| < 300 mm (above: more
 *                                                       than); offset: Carriage2's position + offset is compared
 *                                                       (axes with different zero points); commanded: true
 *                                                       compares the commanded positions instead
 *   { step: load, is: done }                            a step's state: started | running | done | not_started
 *   { step: unload, is: done, part: previous }          ... for the part ahead
 *   { after: Clamp.extend.clear_for_motion }            a moment has happened (for this part)
 *   { after: Clamp.extend.started, delay: 300 }         ... plus a delay (ms)
 *   { afterStep: load, event: started, delay: 200 }     a step's started / done moment plus a delay
 *   { signal: ArmsClear }                               a named signal defined in the project (signals:)
 */

const BlockRef = z.string().regex(/^[A-Za-z][A-Za-z0-9_]*$/, "a block id");
const StepRef = z.string().regex(/^[A-Za-z][A-Za-z0-9_]*$/, "a step id");
const PartRef = z.enum(["this", "previous"]);

export type Condition =
  | { all: Condition[] }
  | { any: Condition[] }
  | { not: Condition }
  | { block: string; is: string }
  | { block: string; position: { below?: number; above?: number } }
  | { block: string; commanded: { below?: number; above?: number } }
  | { block: string; distance: AxisDistance }
  | { step: string; is: "started" | "running" | "done" | "not_started"; part?: "this" | "previous" }
  | { after: string; part?: "this" | "previous"; delay?: RangeInput }
  | { afterStep: string; event: "started" | "done"; part?: "this" | "previous"; delay?: RangeInput }
  | { signal: string };

/** Distance between two axes: |block - (to + offset)| compared with below / above, mm. */
export interface AxisDistance {
  to: string;
  below?: number;
  above?: number;
  offset?: number;
  commanded?: boolean;
}

export const Condition: z.ZodType<Condition> = z.lazy(() =>
  z.union([
    z.strictObject({ all: z.array(Condition).min(1) }),
    z.strictObject({ any: z.array(Condition).min(1) }),
    z.strictObject({ not: Condition }),
    z.strictObject({ block: BlockRef, is: z.string() }),
    z.strictObject({
      block: BlockRef,
      position: z
        .strictObject({ below: z.number().optional(), above: z.number().optional() })
        .refine((p) => p.below !== undefined || p.above !== undefined, "give below and/or above"),
    }),
    z.strictObject({
      block: BlockRef,
      commanded: z
        .strictObject({ below: z.number().optional(), above: z.number().optional() })
        .refine((p) => p.below !== undefined || p.above !== undefined, "give below and/or above"),
    }),
    z.strictObject({
      block: BlockRef,
      distance: z
        .strictObject({
          to: BlockRef,
          below: z.number().min(0).optional(),
          above: z.number().min(0).optional(),
          offset: z.number().optional(),
          commanded: z.boolean().optional(),
        })
        .refine((p) => p.below !== undefined || p.above !== undefined, "give below and/or above"),
    }),
    z.strictObject({
      step: StepRef,
      is: z.enum(["started", "running", "done", "not_started"]),
      part: PartRef.optional(),
    }),
    z.strictObject({
      after: z.string().regex(/^[A-Za-z][A-Za-z0-9_]*\.[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$/, 'use "Block.action.moment"'),
      part: PartRef.optional(),
      delay: RangeInput.optional(),
    }),
    z.strictObject({ signal: z.string().regex(/^[A-Za-z][A-Za-z0-9_]*$/, "a signal name") }),
    z.strictObject({
      afterStep: StepRef,
      event: z.enum(["started", "done"]),
      part: PartRef.optional(),
      delay: RangeInput.optional(),
    }),
  ]),
);

/** Visit every leaf of a condition. */
export function forEachLeaf(c: Condition, fn: (leaf: Condition) => void): void {
  if ("all" in c) c.all.forEach((x) => forEachLeaf(x, fn));
  else if ("any" in c) c.any.forEach((x) => forEachLeaf(x, fn));
  else if ("not" in c) forEachLeaf(c.not, fn);
  else fn(c);
}

/** Step names as the person typed them (falls back to the id). */
export type StepNamer = (stepId: string) => string;

/** A StepNamer for a project: the step's name, or its id if it has none. */
export function stepNamer(steps: { id: string; name?: string }[]): StepNamer {
  // the title (id) is what is shown everywhere since 00.18.00; the name is only a description
  void steps;
  return (id) => id;
}

/** Short human-readable text for a condition, used in reports. Pass names to show steps by their names. */
export function describeCondition(c: Condition, names?: StepNamer): string {
  const d = (x: Condition) => describeCondition(x, names);
  if ("all" in c) return c.all.map(d).join(" AND ");
  if ("any" in c) return `(${c.any.map(d).join(" OR ")})`;
  if ("not" in c) return `NOT (${d(c.not)})`;
  const sn = (id: string) => (names ? `"${names(id)}"` : id);
  const part = (p?: string) => (p === "previous" ? " (previous cycle)" : "");
  const delay = (d?: RangeInput) => (d === undefined ? "" : ` + ${typeof d === "number" ? d : d.typ} ms`);
  const range = positionRange(c);
  if (range) {
    const bits = [];
    if (range.above !== undefined) bits.push(`> ${range.above}`);
    if (range.below !== undefined) bits.push(`< ${range.below}`);
    return `${range.block} ${range.commanded ? "commanded position" : "position"} ${bits.join(" and ")} mm`;
  }
  if ("block" in c && "is" in c) return `${c.block} is ${c.is}`;
  if ("distance" in c) return describeDistance(c.block, c.distance);
  if ("signal" in c) return c.signal;
  if ("step" in c) return `step ${sn(c.step)} ${c.is.replace("_", " ")}${part(c.part)}`;
  if ("afterStep" in c) return `step ${sn(c.afterStep)} ${c.event}${delay(c.delay)}${part(c.part)}`;
  if (!("after" in c)) return "";
  return `${c.after}${delay(c.delay)}${part(c.part)}`;
}

/** "Carriage1 is within 300 mm of Carriage2" (or "more than", with the offset and which positions). */
export function describeDistance(block: string, d: AxisDistance): string {
  const of = `${d.to}${d.offset ? ` ${d.offset > 0 ? "+" : "-"} ${Math.abs(d.offset)} mm` : ""}`;
  const pos = d.commanded ? " (commanded positions)" : "";
  const bits = [];
  if (d.below !== undefined) bits.push(`within ${d.below} mm of ${of}`);
  if (d.above !== undefined) bits.push(`more than ${d.above} mm from ${of}`);
  return `${block} is ${bits.join(" and ")}${pos}`;
}

/** The two axes a condition leaf mentions (a distance test mentions both). */
export function blocksOfLeaf(c: Condition): string[] {
  if ("distance" in c) return [c.block, c.distance.to];
  if ("block" in c) return [c.block];
  if ("after" in c) return [c.after.split(".")[0]!];
  return [];
}

/** For an axis position test (actual or commanded): the block, the limits and which position. */
export function positionRange(c: Condition): { block: string; below?: number; above?: number; commanded: boolean } | undefined {
  if ("position" in c) return { block: c.block, ...c.position, commanded: false };
  if ("commanded" in c) return { block: c.block, ...c.commanded, commanded: true };
  return undefined;
}

/** True if a number is inside a below / above range. */
export function inRange(x: number, r: { below?: number; above?: number }, eps = 0): boolean {
  if (r.below !== undefined && !(x < r.below - eps)) return false;
  if (r.above !== undefined && !(x > r.above + eps)) return false;
  return true;
}

/** True if a condition only tests the machine itself (device states, positions, signals), not steps or moments. */
export function isPhysical(c: Condition): boolean {
  let ok = true;
  forEachLeaf(c, (leaf) => {
    if ("step" in leaf || "after" in leaf || "afterStep" in leaf) ok = false;
  });
  return ok;
}
