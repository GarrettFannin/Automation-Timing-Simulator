import { describeCondition } from "../../src/schema/condition.js";
import type { BlockInstance } from "../../src/schema/project.js";

type Interlock = BlockInstance["interlocks"][number];

/** The interlock as one plain sentence, e.g. "Carriage3.move to a target above 2500 mm waits until ArmsClear." */
export function interlockSentence(block: string, il: Interlock): string {
  const scope = il.whenTarget
    ? il.whenTarget.above !== undefined && il.whenTarget.below !== undefined
      ? ` to a target between ${il.whenTarget.above} and ${il.whenTarget.below} mm`
      : il.whenTarget.above !== undefined
        ? ` to a target above ${il.whenTarget.above} mm`
        : ` to a target below ${il.whenTarget.below} mm`
    : "";
  const verb = il.onBlocked === "fault" ? "faults unless" : "waits until";
  return `${block}.${il.action}${scope} ${verb} ${describeCondition(il.requires)}.`;
}

/** Short form for the diagram box. */
export function interlockShort(il: Interlock): string {
  const scope = il.whenTarget ? (il.whenTarget.above !== undefined ? ` (target > ${il.whenTarget.above})` : ` (target < ${il.whenTarget.below})`) : "";
  return `${il.action}${scope} needs ${describeCondition(il.requires)}`;
}
