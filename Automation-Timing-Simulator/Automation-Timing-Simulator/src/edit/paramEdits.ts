import { isMap, isPair, isScalar, type Node, parseDocument, type YAMLMap } from "yaml";
import type { DefaultsFile } from "../schema/config.js";
import type { ProjectFile } from "../schema/project.js";
import type { BlockLibrary } from "../load.js";
import { currentDefault, normalizeValue, type ParamValue, sameValue } from "../params.js";
import { definitionFor } from "../validateProject.js";

/**
 * Deliberate, previewable edits to parameter values in a project file.
 * Edits are spliced into the original text: only the changed values are rewritten, so comments,
 * spacing and layout everywhere else stay exactly as they were.
 */

export interface ParamMatch {
  blockIndex: number;
  blockId: string;
  blockType: string;
  param: string;
  value: ParamValue | undefined;
  currentDefault: ParamValue | undefined;
}

export interface FindQuery {
  param: string;
  /** Block type without version, e.g. "pneumatic_cylinder". */
  type?: string;
  /** Only blocks with these ids. */
  blocks?: string[];
  /** Only values equal to this. */
  value?: ParamValue;
  /** Only values that differ from today's company default. */
  differsFromDefault?: boolean;
}

export function findParams(
  project: ProjectFile,
  library: BlockLibrary,
  config: DefaultsFile | undefined,
  query: FindQuery,
): ParamMatch[] {
  const matches: ParamMatch[] = [];
  project.blocks.forEach((inst, blockIndex) => {
    const def = definitionFor(library, inst.type);
    if (!def || !def.params.some((p) => p.id === query.param)) return;
    if (query.type && def.type !== query.type) return;
    if (query.blocks && !query.blocks.includes(inst.id)) return;
    const value = normalizeValue(inst.params[query.param]);
    const dflt = currentDefault(def, query.param, config);
    if (query.value !== undefined && !sameValue(value, query.value)) return;
    if (query.differsFromDefault && (value === undefined || sameValue(value, dflt))) return;
    matches.push({ blockIndex, blockId: inst.id, blockType: def.type, param: query.param, value, currentDefault: dflt });
  });
  return matches;
}

export interface ParamChange {
  blockId: string;
  param: string;
  from: ParamValue | undefined;
  to: ParamValue;
}

/** How a value is written: a plain number, true/false, or { min, typ, max }. */
export function valueText(value: ParamValue): string {
  if (typeof value === "boolean") return String(value);
  if (value.min === value.typ && value.typ === value.max) return String(value.typ);
  return `{ min: ${value.min}, typ: ${value.typ}, max: ${value.max} }`;
}

/** Collects text splices against the original source and applies them back to front. */
class Splicer {
  private edits: { at: number; end: number; text: string }[] = [];
  constructor(private readonly source: string) {}
  replace(node: Node, text: string) {
    this.edits.push({ at: node.range![0], end: node.range![1], text });
  }
  insert(at: number, text: string) {
    this.edits.push({ at, end: at, text });
  }
  get count() {
    return this.edits.length;
  }
  apply(): string {
    let out = this.source;
    for (const e of [...this.edits].sort((a, b) => b.at - a.at)) out = out.slice(0, e.at) + e.text + out.slice(e.end);
    return out;
  }
}

/** Sets key: value in a mapping, replacing the value if present or adding a line / entry if not. */
function setInMap(source: string, splice: Splicer, map: YAMLMap, key: string, value: ParamValue): boolean {
  const pair = map.items.find((p) => isPair(p) && isScalar(p.key) && p.key.value === key);
  if (pair && pair.value && (pair.value as Node).range) {
    splice.replace(pair.value as Node, valueText(value));
    return true;
  }
  if (map.flow) {
    // { a: 1, b: 2 } -> insert before the closing brace
    const close = source.lastIndexOf("}", map.range![1]);
    if (close < 0) return false;
    let at = close;
    while (at > 0 && /\s/.test(source[at - 1]!)) at--;
    splice.insert(at, map.items.length ? `, ${key}: ${valueText(value)}` : ` ${key}: ${valueText(value)}`);
    return true;
  }
  const last = map.items[map.items.length - 1];
  if (!last || !isScalar(last.key) || !last.key.range) return false;
  const keyStart = last.key.range[0];
  const lineStart = source.lastIndexOf("\n", keyStart) + 1;
  const indent = source.slice(lineStart, keyStart);
  if (indent.trim() !== "") return false;
  const valueEnd = ((last.value as Node | null)?.range ?? last.key.range)[1];
  const eol = source.indexOf("\n", valueEnd);
  splice.insert(eol < 0 ? source.length : eol, `\n${indent}${key}: ${valueText(value)}`);
  return true;
}

function stampSavedWith(doc: ReturnType<typeof parseDocument>, splice: Splicer, appVersion: string) {
  const node = doc.get("savedWith", true) as Node | undefined;
  if (node && node.range) splice.replace(node, `"${appVersion}"`);
}

/**
 * Applies new values to the given matches and returns the new text.
 * newValue "default" means: each match gets today's company default for its block type.
 * Also stamps savedWith with the app version doing the save (only if something changed).
 */
export function applyParamChanges(
  text: string,
  matches: ParamMatch[],
  newValue: ParamValue | "default",
  appVersion: string,
): { text: string; changes: ParamChange[] } {
  const doc = parseDocument(text);
  const splice = new Splicer(text);
  const changes: ParamChange[] = [];
  for (const m of matches) {
    const to = newValue === "default" ? m.currentDefault : newValue;
    if (to === undefined || sameValue(m.value, to)) continue;
    const params = doc.getIn(["blocks", m.blockIndex, "params"], true);
    if (!isMap(params) || !setInMap(text, splice, params, m.param, to)) {
      throw new Error(`could not edit ${m.blockId}.${m.param}: its "params:" section is not in a form this tool can edit`);
    }
    changes.push({ blockId: m.blockId, param: m.param, from: m.value, to });
  }
  if (!changes.length) return { text, changes };
  stampSavedWith(doc, splice, appVersion);
  return { text: splice.apply(), changes };
}

/** Adds today's company default for every block parameter and PLC value that is missing. Existing values are never touched. */
export function fillMissingParams(
  text: string,
  project: ProjectFile,
  library: BlockLibrary,
  config: DefaultsFile | undefined,
  appVersion: string,
): { text: string; changes: ParamChange[]; unfillable: string[] } {
  const doc = parseDocument(text);
  const splice = new Splicer(text);
  const changes: ParamChange[] = [];
  const unfillable: string[] = [];

  project.blocks.forEach((inst, blockIndex) => {
    const def = definitionFor(library, inst.type);
    if (!def) return;
    for (const p of def.params) {
      if (inst.params[p.id] !== undefined) continue;
      const dflt = currentDefault(def, p.id, config);
      if (dflt === undefined) {
        unfillable.push(`${inst.id}.${p.id}`);
        continue;
      }
      const params = doc.getIn(["blocks", blockIndex, "params"], true);
      if (!isMap(params) || !setInMap(text, splice, params, p.id, dflt)) {
        unfillable.push(`${inst.id}.${p.id} (add a "params:" section to the block first)`);
        continue;
      }
      changes.push({ blockId: inst.id, param: p.id, from: undefined, to: dflt });
    }
  });

  const plc = doc.get("plc", true);
  for (const key of ["scanTime", "inputDelay", "outputDelay"] as const) {
    if (project.plc[key] !== undefined) continue;
    const value = normalizeValue(config?.plc[key]);
    if (value === undefined) unfillable.push(`plc.${key}`);
    else if (!isMap(plc) || !setInMap(text, splice, plc, key, value)) unfillable.push(`plc.${key} (add a "plc:" section first)`);
    else changes.push({ blockId: "plc", param: key, from: undefined, to: value });
  }

  if (!changes.length) return { text, changes, unfillable };
  stampSavedWith(doc, splice, appVersion);
  return { text: splice.apply(), changes, unfillable };
}

export function formatValue(v: ParamValue | undefined): string {
  if (v === undefined) return "(none)";
  if (typeof v === "boolean") return String(v);
  return v.min === v.typ && v.typ === v.max ? String(v.typ) : `${v.min}/${v.typ}/${v.max}`;
}

/** Parses "15", "350/450/600" (min/typ/max) or "true"/"false". */
export function parseValue(text: string): ParamValue {
  if (text === "true" || text === "false") return text === "true";
  const parts = text.split("/").map((s) => Number(s.trim()));
  if (parts.some((n) => !Number.isFinite(n) || n < 0) || (parts.length !== 1 && parts.length !== 3)) {
    throw new Error(`"${text}" is not a value. Use 15, 350/450/600 (min/typ/max), true or false.`);
  }
  const [min, typ, max] = parts.length === 1 ? [parts[0]!, parts[0]!, parts[0]!] : (parts as [number, number, number]);
  if (min > typ || typ > max) throw new Error(`"${text}": min/typ/max must be in order`);
  return { min, typ, max };
}
