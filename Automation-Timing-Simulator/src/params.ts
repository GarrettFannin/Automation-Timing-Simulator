import type { BlockDefinition } from "./schema/block.js";
import type { DefaultsFile } from "./schema/config.js";
import type { BlockInstance, ProjectFile } from "./schema/project.js";
import { type TimeRange, type TimeRangeInput, toTimeRange } from "./schema/time.js";

export type ParamSource = "instance" | "project" | "company" | "block";

export interface ResolvedParam {
  id: string;
  kind: "time" | "fraction" | "number" | "bool";
  value: TimeRange | boolean | undefined;
  /** Where the value came from, so the editor can show "matches default" or "overridden". */
  source: ParamSource | "missing";
}

type RawValue = TimeRangeInput | boolean;

/** Lookup order: instance -> project defaults -> company config -> block definition default. */
export function resolveParams(
  def: BlockDefinition,
  instance: BlockInstance,
  project: ProjectFile,
  config: DefaultsFile | undefined,
): ResolvedParam[] {
  return def.params.map((p) => {
    const candidates: [ParamSource, RawValue | undefined][] = [
      ["instance", instance.params[p.id]],
      ["project", project.defaults[def.type]?.[p.id]],
      ["company", config?.blocks[def.type]?.[p.id]],
      ["block", p.default],
    ];
    const hit = candidates.find(([, v]) => v !== undefined);
    if (!hit) return { id: p.id, kind: p.kind, value: undefined, source: "missing" as const };
    const [source, raw] = hit;
    const value = typeof raw === "boolean" ? raw : toTimeRange(raw!);
    return { id: p.id, kind: p.kind, value, source };
  });
}
