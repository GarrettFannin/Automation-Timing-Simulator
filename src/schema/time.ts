import { z } from "zod";

/**
 * A value that may vary from cycle to cycle: one number (min = typ = max)
 * or a range { min, typ, max }. Used for times (ms), speeds (mm/s) and accelerations (mm/s²).
 */
export const RangeInput = z.union([
  z.number().nonnegative(),
  z.strictObject({
    min: z.number().nonnegative(),
    typ: z.number().nonnegative(),
    max: z.number().nonnegative(),
  }),
]);
export type RangeInput = z.infer<typeof RangeInput>;

export interface Range {
  min: number;
  typ: number;
  max: number;
}

export function toRange(value: RangeInput): Range {
  return typeof value === "number" ? { min: value, typ: value, max: value } : { ...value };
}

export function rangeProblem(range: Range): string | undefined {
  if (range.min > range.typ || range.typ > range.max) {
    return `min (${range.min}) <= typ (${range.typ}) <= max (${range.max}) must hold`;
  }
  return undefined;
}

/** Older names, kept so existing code reads naturally for times. */
export const TimeRangeInput = RangeInput;
export type TimeRangeInput = RangeInput;
export type TimeRange = Range;
export const toTimeRange = toRange;
export const timeRangeProblem = rangeProblem;
