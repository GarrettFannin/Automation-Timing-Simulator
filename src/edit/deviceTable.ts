/**
 * The device table: one row for each device (what every device has), then one row for each further interlock.
 * A device's own settings (they differ by type) are edited in the side panel; the table shows a one-line summary.
 */
import type { BlockLibrary } from "../load.js";
import type { Condition } from "../schema/condition.js";
import type { BlockDefinition } from "../schema/block.js";
import type { DefaultsFile } from "../schema/config.js";
import type { BlockInstance, ProjectFile } from "../schema/project.js";
import { describeCondition } from "../schema/condition.js";
import { definitionFor } from "../validateProject.js";
import { cleanId, placeBlock, renameEverywhere } from "./model.js";

export type DevKey =
  "id" | "type" | "subsystem" | "shared" | "description" | "positions" | "settings" | "action" | "requires" | "onBlocked";

export interface DevColumn {
  key: DevKey;
  title: string;
  /** a device column (on the device's first row only) */
  device: boolean;
  readOnly?: boolean;
  px: number;
  hint: string;
}

export const DEV_COLUMNS: DevColumn[] = [
  { key: "id", title: "Device", device: true, px: 130, hint: "The device's name. Letters, digits and _" },
  { key: "type", title: "Type", device: true, readOnly: true, px: 150, hint: "The kind of device (set when it is made)" },
  { key: "subsystem", title: "Subsystem", device: true, px: 110, hint: "The subsystem it belongs to (machines with subsystems)" },
  { key: "shared", title: "Shared", device: true, px: 62, hint: "yes: steps of several subsystems may command it" },
  { key: "description", title: "Description", device: true, px: 200, hint: "Optional text shown on the device's box" },
  { key: "positions", title: "Positions", device: true, px: 170, hint: 'Axes: named positions in mm, e.g. "home=0; work=2500"' },
  {
    key: "settings",
    title: "Settings",
    device: true,
    readOnly: true,
    px: 260,
    hint: "The device's own settings (they differ by type): edit them in the side panel",
  },
  {
    key: "action",
    title: "Interlock: holds",
    device: false,
    readOnly: true,
    px: 110,
    hint: "The action the interlock holds back (edit in the side panel)",
  },
  {
    key: "requires",
    title: "Until",
    device: false,
    readOnly: true,
    px: 300,
    hint: "What must be true for the action to start (edit in the side panel)",
  },
  {
    key: "onBlocked",
    title: "If blocked",
    device: false,
    readOnly: true,
    px: 80,
    hint: "wait: the action waits; fault: the run stops with a fault (edit in the side panel)",
  },
];
export const devColumn = (k: DevKey) => DEV_COLUMNS.find((c) => c.key === k)!;

export interface DevRow {
  block: string;
  first: boolean;
  /** interlock index, -1: none (a device without interlocks), -2: a new interlock being filled in */
  il: number;
  cat?: string;
  /** an axis (has named positions) */
  axis: boolean;
  /** the condition cannot be written in the cell (positions, distances, nesting): side panel */
  complex: boolean;
  /** an axis interlock for moves into a range only: shown with the action, edited in the side panel */
  whenTarget?: string;
  cells: Record<DevKey, string>;
}

/** A new device's name until the user types one. */
export const UNTITLED_DEVICE = /^untitled_dev_\d+$/;
export const isUntitledDevice = (id: string) => UNTITLED_DEVICE.test(id);

const rangeText = (v: unknown): string => {
  if (typeof v === "number") return String(v);
  if (typeof v === "boolean") return v ? "yes" : "no";
  if (v && typeof v === "object" && "typ" in v) {
    const r = v as { min: number; typ: number; max: number };
    return r.min === r.typ && r.typ === r.max ? String(r.typ) : `${r.min}/${r.typ}/${r.max}`;
  }
  return String(v);
};

/** "valve_response 15 · extend_time 500/600/750 · retract_time 500" (ms, mm as on the device). */
export function settingsSummary(def: BlockDefinition | undefined, params: Record<string, unknown>): string {
  const order = def ? def.params.map((p) => p.id).filter((id) => id in params) : Object.keys(params);
  return order.map((k) => `${k} ${rangeText(params[k])}`).join(" · ");
}

export const positionsText = (p: Record<string, number>) =>
  Object.entries(p)
    .map(([k, v]) => `${k}=${v}`)
    .join("; ");

/** A condition as cell text, or undefined if it cannot be written there (then it is edited in the side panel). */
export function requiresText(c: Condition): string | undefined {
  const leaf = (x: Condition): string | undefined => {
    if ("not" in x) {
      const n = x.not;
      if ("block" in n && "is" in n && Object.keys(n).length === 2) return `${n.block} is not ${n.is}`;
      if ("signal" in n && Object.keys(n).length === 1) return `not signal ${n.signal}`;
      return undefined;
    }
    if ("block" in x && "is" in x && Object.keys(x).length === 2) return `${x.block} is ${x.is}`;
    if ("signal" in x && Object.keys(x).length === 1) return `signal ${x.signal}`;
    return undefined;
  };
  if ("all" in c || "any" in c) {
    const parts = ("all" in c ? c.all : c.any).map(leaf);
    if (parts.some((p) => p === undefined)) return undefined;
    return parts.join("all" in c ? " and " : " or ");
  }
  return leaf(c);
}

/** Cell text into a condition: device states and signals, "not", one kind of and / or. */
export function parseRequires(project: ProjectFile, text: string): { cond?: Condition; error?: string } {
  const t = text.trim().replace(/\s+/g, " ");
  if (!t) return { error: 'Write what must be true, e.g. "ClampL is extended".' };
  const hasAnd = / and /i.test(t);
  const hasOr = / or /i.test(t);
  if (hasAnd && hasOr) return { error: 'Use only "and" or only "or" in one cell. For mixed logic, use the side panel.' };
  const blocks = new Map(project.blocks.map((b) => [b.id.toLowerCase(), b.id]));
  const leaves: Condition[] = [];
  for (const raw of t.split(hasOr ? / or /i : / and /i)) {
    const p = raw.trim();
    let m: RegExpExecArray | null;
    if ((m = /^(not )?signal ([A-Za-z][A-Za-z0-9_]*)$/i.exec(p))) {
      if (!project.signals[m[2]!]) return { error: `There is no signal "${m[2]}".` };
      leaves.push(m[1] ? { not: { signal: m[2]! } } : { signal: m[2]! });
      continue;
    }
    if ((m = /^([A-Za-z][A-Za-z0-9_]*) is (not )?([a-z_]+)$/i.exec(p))) {
      const id = blocks.get(m[1]!.toLowerCase());
      if (!id) return { error: `There is no device "${m[1]}".` };
      const leafC: Condition = { block: id, is: m[3]!.toLowerCase() };
      leaves.push(m[2] ? { not: leafC } : leafC);
      continue;
    }
    if ((m = /^not ([A-Za-z][A-Za-z0-9_]*) is ([a-z_]+)$/i.exec(p))) {
      const id = blocks.get(m[1]!.toLowerCase());
      if (!id) return { error: `There is no device "${m[1]}".` };
      leaves.push({ not: { block: id, is: m[2]!.toLowerCase() } });
      continue;
    }
    return { error: `"${p}" is not understood. Write e.g. "ClampL is extended", "Door is not open", "signal Guard_ok".` };
  }
  return { cond: leaves.length === 1 ? leaves[0]! : hasOr ? { any: leaves } : { all: leaves } };
}

/** The rows of the table, in device order (only the devices given, if any). */
export function deviceRows(project: ProjectFile, library: BlockLibrary, ids?: string[]): DevRow[] {
  const rows: DevRow[] = [];
  const list = ids ? ids.map((id) => project.blocks.find((b) => b.id === id)).filter((b): b is BlockInstance => !!b) : project.blocks;
  for (const b of list) {
    const def = definitionFor(library, b.type);
    const dev: Record<DevKey, string> = {
      id: b.id,
      type: def?.name ?? b.type,
      subsystem: b.subsystem ?? "",
      shared: b.shared ? "yes" : "",
      description: b.label ?? "",
      positions: positionsText(b.positions ?? {}),
      settings: settingsSummary(def, b.params as Record<string, unknown>),
      action: "",
      requires: "",
      onBlocked: "",
    };
    const blank = Object.fromEntries(Object.keys(dev).map((k) => [k, ""])) as Record<DevKey, string>;
    const ils = b.interlocks ?? [];
    const axis = !!def?.axis;
    if (!ils.length)
      rows.push({ block: b.id, first: true, il: -1, complex: false, axis, ...(def ? { cat: def.category } : {}), cells: dev });
    ils.forEach((il, i) => {
      const txt = requiresText(il.requires);
      const wt = il.whenTarget
        ? [
            il.whenTarget.above !== undefined ? `> ${il.whenTarget.above}` : "",
            il.whenTarget.below !== undefined ? `< ${il.whenTarget.below}` : "",
          ]
            .filter(Boolean)
            .join(" and ")
        : undefined;
      rows.push({
        block: b.id,
        first: i === 0,
        il: i,
        axis,
        complex: txt === undefined,
        ...(wt ? { whenTarget: `target ${wt} mm` } : {}),
        ...(def ? { cat: def.category } : {}),
        cells: {
          ...(i === 0 ? dev : blank),
          action: il.action,
          requires: txt ?? describeCondition(il.requires),
          onBlocked: il.onBlocked ?? "wait",
        },
      });
    });
  }
  return rows;
}

const clone = <T>(x: T): T => structuredClone(x);

/** Changes one cell. A device renamed is renamed everywhere. */
export function setDeviceCell(
  project: ProjectFile,
  library: BlockLibrary,
  blockId: string,
  il: number,
  key: DevKey,
  text: string,
): { project: ProjectFile; error?: string; renamedTo?: string } {
  const value = text.trim();
  if (key === "type" || key === "settings") return { project };
  const b0 = project.blocks.find((x) => x.id === blockId);
  if (!b0) return { project, error: `No device "${blockId}".` };
  if (key === "id") {
    const id = cleanId(value, "block");
    if (!id) return { project, error: `"${value}" cannot be a device name (letters, digits and _).` };
    if (id === blockId) return { project };
    if (project.blocks.some((x) => x.id.toLowerCase() === id.toLowerCase() && x.id !== blockId))
      return { project, error: `There is already a device "${id}".` };
    return { project: renameEverywhere(project, { blocks: new Map([[blockId, id]]) }), renamedTo: id };
  }
  const p = clone(project);
  const b = p.blocks.find((x) => x.id === blockId)!;
  if (key === "description") {
    if (value) b.label = value;
    else delete b.label;
    return { project: p };
  }
  if (key === "subsystem") {
    if (!value) {
      delete b.subsystem;
      return { project: p };
    }
    const s = p.subsystems.find((x) => x.id.toLowerCase() === value.toLowerCase() || (x.name ?? "").toLowerCase() === value.toLowerCase());
    if (!s) return { project, error: `There is no subsystem "${value}".` };
    b.subsystem = s.id;
    return { project: p };
  }
  if (key === "shared") {
    if (/^(yes|y|true|1|x)$/i.test(value)) b.shared = true;
    else if (!value || /^(no|n|false|0)$/i.test(value)) delete b.shared;
    else return { project, error: 'Shared: write "yes", or leave it empty.' };
    return { project: p };
  }
  if (key === "positions") {
    if (!definitionFor(library, b.type)?.axis) return { project, error: `${b.id} is not an axis: it has no positions.` };
    const out: Record<string, number> = {};
    for (const part of value
      .split(/[;\n]/)
      .map((x) => x.trim())
      .filter(Boolean)) {
      const m = /^([A-Za-z][A-Za-z0-9_]*)\s*[=:]\s*(-?[\d.]+)\s*(mm)?$/.exec(part);
      if (!m || !Number.isFinite(Number(m[2]))) return { project, error: `Positions: "${part}" is not name=mm (e.g. home=0; work=2500).` };
      out[m[1]!] = Number(m[2]);
    }
    b.positions = out;
    return { project: p };
  }
  // interlock cells
  const ils = b.interlocks ?? [];
  if (il < 0 || il >= ils.length) return { project, error: "Add the interlock first (+ Interlock)." };
  const it = ils[il]!;
  if (key === "action") {
    const def = definitionFor(library, b.type);
    const a = def?.actions.find((x) => x.id.toLowerCase() === value.toLowerCase());
    if (!a) return { project, error: `${b.id} has no action "${value}" (${def?.actions.map((x) => x.id).join(", ") ?? ""}).` };
    it.action = a.id;
    return { project: p };
  }
  if (key === "requires") {
    const r = parseRequires(p, value);
    if (r.error) return { project, error: r.error };
    it.requires = r.cond!;
    return { project: p };
  }
  if (key === "onBlocked") {
    if (!/^(wait|fault)$/i.test(value)) return { project, error: 'If blocked: "wait" or "fault".' };
    it.onBlocked = value.toLowerCase() as "wait" | "fault";
    return { project: p };
  }
  return { project };
}

/** A new interlock (both the action and what it waits for chosen). It waits by default. */
export function addInterlock(
  project: ProjectFile,
  library: BlockLibrary,
  blockId: string,
  action: string,
  requires: string,
): { project: ProjectFile; error?: string } {
  const b0 = project.blocks.find((x) => x.id === blockId);
  if (!b0) return { project, error: `No device "${blockId}".` };
  const def = definitionFor(library, b0.type);
  const a = def?.actions.find((x) => x.id.toLowerCase() === action.toLowerCase());
  if (!a) return { project, error: `${blockId} has no action "${action}".` };
  const r = parseRequires(project, requires);
  if (r.error) return { project, error: r.error };
  const p = clone(project);
  const b = p.blocks.find((x) => x.id === blockId)!;
  b.interlocks = [...(b.interlocks ?? []), { action: a.id, requires: r.cond!, onBlocked: "wait" }];
  return { project: p };
}

/**
 * Deletes table rows: a device's first row is the device (it goes with its interlocks); any other row is one
 * interlock. Steps that commanded a deleted device are left as they are (shown as problems).
 */
export function deleteDeviceRows(
  project: ProjectFile,
  rows: { block: string; first: boolean; il: number }[],
): { project: ProjectFile; devices: string[]; interlocks: number } {
  const whole = new Set(rows.filter((r) => r.first).map((r) => r.block));
  const p = clone(project);
  let interlocks = 0;
  const byBlock = new Map<string, number[]>();
  for (const r of rows) if (!whole.has(r.block) && r.il >= 0) byBlock.set(r.block, [...(byBlock.get(r.block) ?? []), r.il]);
  for (const [id, list] of byBlock) {
    const b = p.blocks.find((x) => x.id === id);
    if (!b) continue;
    for (const i of [...new Set(list)].sort((a, c) => c - a)) {
      b.interlocks.splice(i, 1);
      interlocks++;
    }
  }
  p.blocks = p.blocks.filter((b) => !whole.has(b.id));
  return { project: p, devices: [...whole], interlocks };
}

/** A new device of the type chosen: company defaults, a placeholder name (untitled_dev_N) until one is typed. */
export function insertDevice(
  project: ProjectFile,
  def: BlockDefinition,
  config: DefaultsFile | undefined,
  afterId?: string,
  subsystem?: string,
): { project: ProjectFile; id: string } {
  const p = clone(project);
  const taken = new Set(p.blocks.map((b) => b.id));
  let n = 1;
  while (taken.has(`untitled_dev_${n}`)) n++;
  const b = placeBlock(def, config, [...taken]);
  b.id = `untitled_dev_${n}`;
  if (subsystem && p.subsystems.length) b.subsystem = subsystem;
  const last = p.blocks[p.blocks.length - 1]?.layout;
  b.layout = { x: (last?.x ?? -300) + 300, y: last?.y ?? 0 };
  const at = afterId ? p.blocks.findIndex((x) => x.id === afterId) : -1;
  p.blocks.splice(at >= 0 ? at + 1 : p.blocks.length, 0, b);
  return { project: p, id: b.id };
}
