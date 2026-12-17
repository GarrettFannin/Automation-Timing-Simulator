import { z } from "zod";

/**
 * A duration in milliseconds. Either one number (min = typ = max)
 * or a range { min, typ, max } for things that vary from cycle to cycle.
 */
export const TimeRangeInput = z.union([
  z.number().nonnegative(),
  z.strictObject({
    min: z.number().nonnegative(),
    typ: z.number().nonnegative(),
    max: z.number().nonnegative(),
  }),
]);
export type TimeRangeInput = z.infer<typeof TimeRangeInput>;

export interface TimeRange {
  min: number;
  typ: number;
  max: number;
}

export function toTimeRange(value: TimeRangeInput): TimeRange {
  return typeof value === "number" ? { min: value, typ: value, max: value } : { ...value };
}

export function timeRangeProblem(range: TimeRange): string | undefined {
  if (range.min > range.typ || range.typ > range.max) {
    return `min (${range.min}) <= typ (${range.typ}) <= max (${range.max}) must hold`;
  }
  return undefined;
}
