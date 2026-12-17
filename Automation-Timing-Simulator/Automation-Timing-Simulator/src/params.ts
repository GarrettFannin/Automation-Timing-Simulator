import type { BlockDefinition, ParamKind } from "./schema/block.js";
import type { DefaultsFile } from "./schema/config.js";
import type { BlockInstance } from "./schema/project.js";
import { type TimeRange, type TimeRangeInput, toTimeRange } from "./schema/time.js";

/**
 * Parameter values live in the project file, in full, on each block.
 * The company defaults are used only when a block is placed (or when someone
 * explicitly runs fill-defaults / find-replace); they never change a project by themselves.
 */

export type ParamValue = TimeRange | boolean;

export interface ResolvedParam {
  id: string;
  kind: ParamKind;
  /** The value stored in the project, or undefined if the block is missing it. */
  value: ParamValue | undefined;
  /** What a newly placed block would get today (company default, else block default). */
  currentDefault: ParamValue | undefined;
  /** True when the stored value differs from today's default: information only, never changed automatically. */
  differsFromDefault: boolean;
}

export function normalizeValue(raw: TimeRangeInput | boolean | undefined): ParamValue | undefined {
  if (raw === undefined) return undefined;
  return typeof raw === "boolean" ? raw : toTimeRange(raw);
}

export function sameValue(a: ParamValue | undefined, b: ParamValue | undefined): boolean {
  if (a === undefined || b === undefined) return a === b;
  if (typeof a === "boolean" || typeof b === "boolean") return a === b;
  return a.min === b.min && a.typ === b.typ && a.max === b.max;
}

/** The value a newly placed block gets today: company default, else the block definition's default. */
export function currentDefault(
  def: BlockDefinition,
  paramId: string,
  config: DefaultsFile | undefined,
): ParamValue | undefined {
  const p = def.params.find((x) => x.id === paramId);
  return normalizeValue(config?.blocks[def.type]?.[paramId] ?? p?.default);
}

export function resolveParams(
  def: BlockDefinition,
  instance: BlockInstance,
  config: DefaultsFile | undefined,
): ResolvedParam[] {
  return def.params.map((p) => {
    const value = normalizeValue(instance.params[p.id]);
    const dflt = currentDefault(def, p.id, config);
    return {
      id: p.id,
      kind: p.kind,
      value,
      currentDefault: dflt,
      differsFromDefault: value !== undefined && dflt !== undefined && !sameValue(value, dflt),
    };
  });
}
