import { type AxisDistance, type Condition, describeCondition, inRange, positionRange } from "../schema/condition.js";

export type StepStatus = "pending" | "armed" | "running" | "done";

/** What the condition evaluator can ask the running simulation. */
export interface ConditionWorld {
  /** Test bench: a test about something outside the subsystem under test, forced on or off (undefined: not forced). */
  forced?: (leaf: Condition) => boolean | undefined;
  /** Interlock check of a move: its target, used as the axis's commanded position by distance tests. */
  pendingTarget?: { block: string; target: number };
  now: number;
  /** Part the condition is evaluated for. */
  part: number;
  blockState(id: string): string;
  blockPosition(id: string): number;
  /** Target of the move last started on an axis (its start position before any move). */
  blockCommanded(id: string): number;
  /** Status of a step for a part, or "none" for a part before part 0. */
  stepStatus(stepId: string, part: number): StepStatus | "none";
  /** Time a moment happened for a part ("Block.action.moment" or "step:<id>.<started|done>"), undefined if not yet. */
  momentTime(key: string, part: number): number | undefined;
  /** Delay value (ms) for this simulation mode. */
  delayMs(c: { delay?: unknown }): number;
  /** The definition of a named signal. */
  signal(name: string): Condition;
  /** Step names for messages. */
  stepName?: (id: string) => string;
}

const EPS = 1e-9;

/**
 * mode "full": the real condition.
 * mode "sequence": device-state and position tests count as true, so the result says
 * whether the step's turn has come in the sequence (used to measure waiting time).
 */
export function evaluate(c: Condition, w: ConditionWorld, mode: "full" | "sequence" = "full"): boolean {
  if ("all" in c) return c.all.every((x) => evaluate(x, w, mode));
  if ("any" in c) return c.any.some((x) => evaluate(x, w, mode));
  if ("not" in c) return mode === "sequence" && mentionsDevice(c.not) ? true : !evaluate(c.not, w, mode);
  if ("signal" in c) return mode === "sequence" ? true : evaluate(w.signal(c.signal), w, mode);
  const f = w.forced?.(c);
  if (f !== undefined) return mode === "sequence" ? true : f;
  if ("block" in c) {
    if (mode === "sequence") return true;
    if ("distance" in c) return inRange(axisGap(c.block, c.distance, w), c.distance, EPS);
    const range = positionRange(c);
    if (range) return inRange(range.commanded ? w.blockCommanded(c.block) : w.blockPosition(c.block), range, EPS);
    return "is" in c && w.blockState(c.block) === c.is;
  }
  const part = "part" in c && c.part === "previous" ? w.part - 1 : w.part;
  if ("step" in c) {
    const s = w.stepStatus(c.step, part);
    if (s === "none") return c.is === "done" || c.is === "started";
    switch (c.is) {
      case "done":
        return s === "done";
      case "running":
        return s === "running";
      case "started":
        return s === "running" || s === "done";
      case "not_started":
        return s === "pending" || s === "armed";
    }
  }
  const key = "afterStep" in c ? `step:${c.afterStep}.${c.event}` : c.after;
  if (part < 0) return true;
  const t = w.momentTime(key, part);
  return t !== undefined && t + w.delayMs(c) <= w.now + EPS;
}

function mentionsDevice(c: Condition): boolean {
  if ("all" in c) return c.all.some(mentionsDevice);
  if ("any" in c) return c.any.some(mentionsDevice);
  if ("not" in c) return mentionsDevice(c.not);
  return "block" in c || "signal" in c;
}

/** The parts of a condition that are not met right now, as readable text. */
export function unmet(c: Condition, w: ConditionWorld): string[] {
  if (evaluate(c, w)) return [];
  if ("all" in c) return c.all.flatMap((x) => unmet(x, w));
  const d = (x: Condition) => describeCondition(x, w.stepName);
  if ("any" in c) return [`none of: ${c.any.map(d).join(" / ")}`];
  if ("not" in c) return [`NOT (${d(c.not)}) is false`];
  if ("signal" in c) return [`${c.signal} (${unmet(w.signal(c.signal), w).join("; ")})`];
  if (w.forced?.(c) === false) return [`${d(c)} (forced off)`];
  if ("distance" in c) return [`${d(c)} (they are ${round(axisGap(c.block, c.distance, w))} mm apart)`];
  if ("block" in c && "position" in c) {
    return [`${d(c)} (it is at ${round(w.blockPosition(c.block))} mm)`];
  }
  if ("block" in c && "commanded" in c) {
    return [`${d(c)} (it is commanded to ${round(w.blockCommanded(c.block))} mm)`];
  }
  if ("block" in c && "is" in c) {
    const now = w.blockState(c.block);
    // timers, timed processes and manual operations stay "done" until they are reset
    const hint = now === "done" && c.is === "idle" ? `; it stays done until reset: to test that it is not running, use NOT (${c.block} is running / working / timing)` : "";
    return [`${d(c)} (it is ${now}${hint})`];
  }
  return [d(c)];
}

const round = (x: number) => Math.round(x * 10) / 10;

/** |a - (b + offset)|: actual positions, or commanded ones. */
export function axisGap(a: string, d: AxisDistance, w: Pick<ConditionWorld, "blockPosition" | "blockCommanded" | "pendingTarget">): number {
  const cmd = (id: string) => (w.pendingTarget?.block === id ? w.pendingTarget.target : w.blockCommanded(id));
  const pos = d.commanded ? cmd : w.blockPosition;
  return Math.abs(pos(a) - (pos(d.to) + (d.offset ?? 0)));
}
