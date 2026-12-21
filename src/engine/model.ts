import type { BlockDefinition, ParamKind } from "../schema/block.js";
import type { ProjectFile } from "../schema/project.js";
import { type RangeInput, toRange } from "../schema/time.js";
import type { BlockLibrary } from "../load.js";
import { definitionFor } from "../validateProject.js";

/**
 * min = best case (everything as fast as it can be), typ = typical, max = worst case.
 * For times "fast" means the min value; for speeds and accelerations it means the max value.
 */
export type Mode = "min" | "typ" | "max";

export function pick(value: RangeInput, kind: ParamKind, mode: Mode): number {
  const r = toRange(value);
  const fasterIsHigher = kind === "speed" || kind === "accel";
  if (mode === "typ") return r.typ;
  if (mode === "min") return fasterIsHigher ? r.max : r.min;
  return fasterIsHigher ? r.min : r.max;
}

export interface BlockModel {
  id: string;
  label: string;
  def: BlockDefinition;
  /** Numeric params for this mode (ms, mm, mm/s, mm/s², fraction). */
  num: Record<string, number>;
  bool: Record<string, boolean>;
  initialState: string;
  positions: Record<string, number>;
  startPosition: number;
}

export interface MachineModel {
  project: ProjectFile;
  mode: Mode;
  blocks: Map<string, BlockModel>;
  scanMs: number;
  inputDelayMs: number;
  outputDelayMs: number;
  /** Times given in steps for single action calls ("time:"), by "stepId#callIndex", ms. */
  callTimes: Map<string, number>;
}

/**
 * Chooses the number used for one value. Default: by mode (best / typical / worst).
 * ref is "Block.param" for block values and "plc.scanTime" etc. for PLC values.
 */
export type Picker = (value: RangeInput, kind: ParamKind, ref: string) => number;

/** Builds the numbers for one simulation mode. Assumes the project passed validateProject. */
export function buildModel(project: ProjectFile, library: BlockLibrary, mode: Mode, picker?: Picker): MachineModel {
  const choose: Picker = picker ?? ((v, kind) => pick(v, kind, mode));
  const blocks = new Map<string, BlockModel>();
  for (const inst of project.blocks) {
    const def = definitionFor(library, inst.type);
    if (!def) throw new Error(`block type ${inst.type} is not installed`);
    const num: Record<string, number> = {};
    const bool: Record<string, boolean> = {};
    for (const p of def.params) {
      const v = inst.params[p.id];
      if (v === undefined) throw new Error(`${inst.id}.${p.id} has no value`);
      if (typeof v === "boolean") bool[p.id] = v;
      else num[p.id] = choose(v, p.kind, `${inst.id}.${p.id}`);
    }
    const start = inst.startPosition;
    blocks.set(inst.id, {
      id: inst.id,
      label: inst.label ?? inst.id,
      def,
      num,
      bool,
      initialState: inst.initialState ?? def.initialState,
      positions: inst.positions,
      startPosition: typeof start === "string" ? inst.positions[start]! : (start ?? 0),
    });
  }
  const callTimes = new Map<string, number>();
  for (const st of project.steps) {
    st.actions.forEach((c, ci) => {
      if (typeof c !== "string" && c.time !== undefined) callTimes.set(`${st.id}#${ci}`, choose(c.time, "time", `${st.id}.${c.do}`));
    });
  }
  const plc = project.plc;
  const t = (v: RangeInput | undefined, ref: string) => (v === undefined ? 0 : choose(v, "time", ref));
  return {
    project,
    mode,
    blocks,
    scanMs: t(plc.scanTime, "plc.scanTime"),
    inputDelayMs: t(plc.inputDelay, "plc.inputDelay"),
    outputDelayMs: t(plc.outputDelay, "plc.outputDelay"),
    callTimes,
  };
}
