import type { DefaultsFile } from "../schema/config.js";
import { type Condition, Condition as ConditionSchema, describeCondition } from "../schema/condition.js";
import type { ActionCall, ProjectFile, Step } from "../schema/project.js";
import type { RangeInput } from "../schema/time.js";
import type { BlockLibrary } from "../load.js";
import { cycleInfo } from "../engine/cycle.js";
import { callTarget, definitionFor } from "../validateProject.js";
import { flowNumbers } from "./flowNumbers.js";
import { cleanId, placeBlock, renameEverywhere, untitledId } from "./model.js";
import { type Cell, type SheetOut, writeXlsx } from "../io/xlsx.js";

/**
 * The step table: the same steps as the step chart, one row per action (a step with no actions has one row).
 * Step columns are filled on a step's first row only. Times are in seconds. Used by the table view, by paste from
 * Excel and by Excel import / export. Every function returns a new project; nothing is changed in place.
 */

export type ColKey =
  | "no"
  | "start"
  | "waited"
  | "subsystem"
  | "id"
  | "description"
  | "device"
  | "action"
  | "to"
  | "time"
  | "ran"
  | "late"
  | "min"
  | "max"
  | "does"
  | "startsWhen"
  | "notes";
/** Columns from the last run (shown only after a run; not exported, not read back). */
export const RUN_COLUMNS: ColKey[] = ["start", "waited", "ran", "late"];

export interface Column {
  key: ColKey;
  title: string;
  /** a step column (first row of a step only); otherwise an action column */
  step: boolean;
  /** read only (shown, never typed into or imported) */
  readOnly?: boolean;
  /** width in the app, px, and in Excel, characters */
  px: number;
  xl: number;
  hint: string;
}

export const COLUMNS: Column[] = [
  { key: "no", title: "No.", step: true, readOnly: true, px: 48, xl: 6, hint: "Flow number (from the starts-when flow; not read back)" },
  {
    key: "subsystem",
    title: "Subsystem",
    step: true,
    px: 110,
    xl: 14,
    hint: "The subsystem the step belongs to (machines with subsystems)",
  },
  { key: "id", title: "Step", step: true, px: 130, xl: 18, hint: "The step's title (id). Letters, digits and _" },
  { key: "description", title: "Description", step: true, px: 170, xl: 28, hint: "Optional, shown under the title" },
  {
    key: "startsWhen",
    title: "Starts when",
    step: true,
    px: 230,
    xl: 34,
    hint: 'e.g. "RB1_toL done", "RB1_inn started + 8 s", "unload done (previous cycle)", "previous cycle complete", "A done and B done". Empty: after the step above',
  },
  {
    key: "waited",
    title: "Waited for",
    step: true,
    readOnly: true,
    px: 230,
    xl: 34,
    hint: "From the last run: the gate that was met last, so the one that held the step back (the waterfall's arrow); then any busy device or interlock hold",
  },
  { key: "device", title: "Device", step: false, px: 110, xl: 14, hint: "The device this action commands. Empty: no action" },
  { key: "action", title: "Action", step: false, px: 90, xl: 11, hint: "One of the device's actions (move, work, extend...)" },
  { key: "to", title: "To", step: false, px: 70, xl: 9, hint: "Moves: a named position or mm" },
  {
    key: "start",
    title: "Start (s)",
    step: true,
    readOnly: true,
    px: 70,
    xl: 9,
    hint: "From the last run: when the step started in a steady cycle, from the end of the previous cycle (its Part complete step), as on a waterfall",
  },
  {
    key: "time",
    title: "Set time (s)",
    step: false,
    px: 78,
    xl: 9,
    hint: "This action's time in this step, seconds (typical). Empty: the device's own value",
  },
  {
    key: "ran",
    title: "Sim time (s)",
    step: false,
    readOnly: true,
    px: 78,
    xl: 8,
    hint: "From the last run: how long this action ran in a steady cycle",
  },
  {
    key: "late",
    title: "Start delay (s)",
    step: false,
    readOnly: true,
    px: 86,
    xl: 8,
    hint: "From the last run: how long after its step started the action began (device busy, held by an interlock, or its own start condition). Hover for why",
  },
  { key: "min", title: "Min (s)", step: false, px: 62, xl: 8, hint: "Optional: shortest time, seconds" },
  { key: "max", title: "Max (s)", step: false, px: 62, xl: 8, hint: "Optional: longest time, seconds" },
  { key: "does", title: "Does", step: false, px: 190, xl: 32, hint: "What the action does here, in words" },
  { key: "notes", title: "Notes", step: true, px: 160, xl: 30, hint: "Free text" },
];
export const column = (k: ColKey) => COLUMNS.find((c) => c.key === k)!;

export interface Row {
  step: string;
  stepIndex: number;
  /** index in step.actions; -1 for a step with no actions */
  action: number;
  first: boolean;
  last: boolean;
  cells: Record<ColKey, string>;
  /** the start condition cannot be written as text: shown as a sentence, edited in the side panel */
  complexStart: boolean;
  /** the action takes one set time, so Time / Min / Max apply */
  timed: boolean;
  needsTarget: boolean;
  /** the device's own time, seconds, shown greyed when the step gives none */
  defaultTime?: string;
  /** the device type's category (Motion, Process, Operator...), for its colour */
  cat?: string;
}

// ------------------------------------------------------------------ numbers

/** ms -> "5.5" (seconds; exact to 1 µs) */
export const secText = (ms: number) => String(Math.round(ms * 1000) / 1e6);

/** "5.5", "5,5", "5.5 s", "5500 ms" -> ms. undefined for "", NaN for text that is not a time. */
export function parseSeconds(text: string): number | undefined {
  const t = text.trim().toLowerCase().replace(",", ".");
  if (!t) return undefined;
  const m = /^(-?\d+(?:\.\d+)?|\.\d+)\s*(ms|s|sec|secs|seconds?)?$/.exec(t);
  if (!m) return NaN;
  const n = Number(m[1]);
  if (n < 0) return NaN;
  return Math.round((m[2] === "ms" ? n : n * 1000) * 1000) / 1000;
}

const rangeOf = (r: RangeInput | undefined) => (r === undefined ? undefined : typeof r === "number" ? { min: r, typ: r, max: r } : r);

// ------------------------------------------------------------------ starts when as text

/** The cycle-complete step for the sequence a step belongs to ("previous cycle complete"). */
function cycleStepFor(project: ProjectFile, stepId: string): string | undefined {
  try {
    const info = cycleInfo(project);
    const si = project.steps.findIndex((s) => s.id === stepId);
    return (si >= 0 ? info.sequences[info.seqOfStep[si]!]?.cycleCompleteStep : undefined) ?? info.cycleCompleteStep;
  } catch {
    return undefined;
  }
}

function leafText(c: Condition, cycleStep: string | undefined): string | undefined {
  const prev = (p?: string) => (p === "previous" ? " (previous cycle)" : "");
  const delay = (d?: RangeInput) => {
    if (d === undefined) return "";
    if (typeof d !== "number" && (d.min !== d.typ || d.max !== d.typ)) return undefined;
    return ` + ${secText(typeof d === "number" ? d : d.typ)} s`;
  };
  if ("step" in c) {
    if (c.is === "done" && c.part === "previous" && c.step === cycleStep) return "previous cycle complete";
    return `${c.step} ${c.is.replace("_", " ")}${prev(c.part)}`;
  }
  if ("afterStep" in c) {
    const d = delay(c.delay);
    return d === undefined ? undefined : `${c.afterStep} ${c.event}${d}${prev(c.part)}`;
  }
  if ("after" in c) {
    const d = delay(c.delay);
    return d === undefined ? undefined : `${c.after}${d}${prev(c.part)}`;
  }
  if ("block" in c && "is" in c) return `${c.block} is ${c.is}`;
  if ("signal" in c) return `signal ${c.signal}`;
  return undefined;
}

/** A start condition as table text, or undefined when it is too complex for text (NOT, positions, mixed AND / OR). */
export function startText(project: ProjectFile, stepId: string, c: Condition | undefined): string | undefined {
  if (!c) return "";
  const cs = cycleStepFor(project, stepId);
  const list = "all" in c ? c.all : "any" in c ? c.any : [c];
  const texts = list.map((x) => leafText(x, cs));
  if (texts.some((t) => t === undefined)) return undefined;
  return texts.join("all" in c ? " and " : " or ");
}

/** Parses starts-when text. "" -> no condition (after the step above). */
export function parseStart(project: ProjectFile, stepId: string, text: string): { cond?: Condition; error?: string } {
  const t = text.trim().replace(/\s+/g, " ");
  if (!t) return {};
  const hasAnd = / and /i.test(t);
  const hasOr = / or /i.test(t);
  if (hasAnd && hasOr)
    return { error: 'Use only "and" or only "or" in one cell. For mixed logic, use the condition editor in the side panel.' };
  const parts = t.split(hasOr ? / or /i : / and /i);
  const steps = new Set(project.steps.map((s) => s.id));
  const blocks = new Set(project.blocks.map((b) => b.id));
  const findStep = (id: string) => [...steps].find((s) => s.toLowerCase() === id.toLowerCase());
  const leaves: Condition[] = [];
  for (const raw of parts) {
    let p = raw.trim();
    let part: "previous" | undefined;
    const pm = /\s*\(?\s*(?:of the |in the )?previous cycle\s*\)?\s*$/i.exec(p);
    if (/^previous cycle( is)? complete$/i.test(p) || /^cycle complete$/i.test(p)) {
      const cs = cycleStepFor(project, stepId);
      if (!cs) return { error: "This machine has no cycle-complete step." };
      leaves.push({ step: cs, is: "done", part: "previous" });
      continue;
    }
    if (pm && pm.index > 0) {
      part = "previous";
      p = p.slice(0, pm.index).trim();
    }
    let delay: number | undefined;
    const dm = /\s*\+\s*([\d.,]+\s*(?:ms|s|sec|secs|seconds?)?)$/i.exec(p);
    if (dm) {
      delay = parseSeconds(dm[1]!);
      if (delay === undefined || Number.isNaN(delay))
        return { error: `"${raw.trim()}": the delay is not a time (write + 8 s or + 500 ms).` };
      p = p.slice(0, dm.index).trim();
    }
    let m: RegExpExecArray | null;
    if ((m = /^signal ([A-Za-z][A-Za-z0-9_]*)$/i.exec(p))) {
      if (!project.signals[m[1]!]) return { error: `There is no signal "${m[1]}".` };
      leaves.push({ signal: m[1]! });
      continue;
    }
    if ((m = /^([A-Za-z][A-Za-z0-9_]*)\.([a-z][a-z0-9_]*)\.([a-z][a-z0-9_]*)$/i.exec(p))) {
      if (!blocks.has(m[1]!)) return { error: `There is no device "${m[1]}".` };
      leaves.push({
        after: `${m[1]}.${m[2]!.toLowerCase()}.${m[3]!.toLowerCase()}`,
        ...(part ? { part } : {}),
        ...(delay !== undefined ? { delay } : {}),
      });
      continue;
    }
    if ((m = /^([A-Za-z][A-Za-z0-9_]*) is ([a-z_]+)$/i.exec(p)) && blocks.has(m[1]!)) {
      if (delay !== undefined) return { error: `"${raw.trim()}": a device state cannot have a delay.` };
      leaves.push({ block: m[1]!, is: m[2]!.toLowerCase() });
      continue;
    }
    if ((m = /^([A-Za-z][A-Za-z0-9_]*)(?: is)?(?: (done|started|running|not started|not_started|finished|complete))?$/i.exec(p))) {
      const id = findStep(m[1]!);
      if (!id) return { error: `There is no step "${m[1]}".` };
      if (id === stepId && part !== "previous") return { error: "A step cannot wait for itself in the same cycle. Add (previous cycle)." };
      let is = (m[2] ?? "done").toLowerCase().replace(" ", "_");
      if (is === "finished" || is === "complete") is = "done";
      if (delay !== undefined) {
        if (is !== "done" && is !== "started") return { error: `"${raw.trim()}": a delay goes after "started" or "done".` };
        leaves.push({ afterStep: id, event: is as "done" | "started", ...(part ? { part } : {}), ...(delay ? { delay } : {}) });
      } else leaves.push({ step: id, is: is as "done", ...(part ? { part } : {}) });
      continue;
    }
    return {
      error: `"${raw.trim()}" is not understood. Write a step, e.g. "RB1_toL done", "RB1_inn started + 8 s", "unload done (previous cycle)".`,
    };
  }
  return { cond: leaves.length === 1 ? leaves[0]! : hasOr ? { any: leaves } : { all: leaves } };
}

// ------------------------------------------------------------------ rows

const callOf = (call: ActionCall) => (typeof call === "string" ? { do: call } : call);
/** The short form when nothing but "do" is set. */
const tidy = (c: Exclude<ActionCall, string>): ActionCall => {
  const out = Object.fromEntries(Object.entries(c).filter(([, v]) => v !== undefined)) as Exclude<ActionCall, string>;
  return Object.keys(out).length === 1 ? out.do : out;
};

function actionInfo(project: ProjectFile, library: BlockLibrary, call: ActionCall) {
  const t = callTarget(call);
  const b = project.blocks.find((x) => x.id === t.block);
  const def = b ? definitionFor(library, b.type) : undefined;
  const act = def?.actions.find((a) => a.id === t.action);
  const timedPhases = act?.phases.filter((ph) => "duration" in ph) ?? [];
  const timed = !!act && timedPhases.length === 1 && !act.phases.some((ph) => "move" in ph);
  let defaultTime: string | undefined;
  if (timed && b) {
    const d = (timedPhases[0] as { duration: string | RangeInput }).duration;
    const v = typeof d === "string" ? b.params[d] : d;
    if (v !== undefined && typeof v !== "boolean") defaultTime = secText(rangeOf(v)!.typ);
  }
  return { t, b, def, act, timed, needsTarget: !!act?.needsTarget, defaultTime };
}

/** The rows of the steps given (all steps when not given), in that order. */
export function tableRows(project: ProjectFile, library: BlockLibrary, stepIds?: string[]): Row[] {
  const nums = flowNumbers(project);
  const subName = (id?: string) => (id ? (project.subsystems.find((s) => s.id === id)?.id ?? id) : "");
  const rows: Row[] = [];
  const ids = stepIds ?? project.steps.map((s) => s.id);
  for (const id of ids) {
    const stepIndex = project.steps.findIndex((s) => s.id === id);
    const s = project.steps[stepIndex];
    if (!s) continue;
    const st = startText(project, s.id, s.startWhen);
    const stepCells = {
      no: nums.get(s.id) ?? "",
      start: "",
      waited: "",
      subsystem: subName(s.subsystem),
      id: s.id,
      description: s.name ?? "",
      startsWhen: st ?? describeCondition(s.startWhen!),
      notes: s.notes ?? "",
    };
    const n = Math.max(1, s.actions.length);
    for (let a = 0; a < n; a++) {
      const call = s.actions[a];
      const info = call ? actionInfo(project, library, call) : undefined;
      const c = call ? callOf(call) : undefined;
      const r = rangeOf(c?.time);
      const blank = { no: "", start: "", waited: "", subsystem: "", id: "", description: "", startsWhen: "", notes: "" };
      rows.push({
        step: s.id,
        stepIndex,
        action: call ? a : -1,
        first: a === 0,
        last: a === n - 1,
        complexStart: st === undefined,
        timed: !!info?.timed,
        needsTarget: !!info?.needsTarget,
        defaultTime: info?.defaultTime,
        ...(info?.def ? { cat: info.def.category } : {}),
        cells: {
          ...(a === 0 ? stepCells : blank),
          device: info?.t.block ?? "",
          action: info?.t.action ?? "",
          to: info?.t.to !== undefined ? String(info.t.to) : "",
          time: r ? secText(r.typ) : "",
          ran: "",
          late: "",
          min: r && (r.min !== r.typ || r.max !== r.typ) ? secText(r.min) : "",
          max: r && (r.min !== r.typ || r.max !== r.typ) ? secText(r.max) : "",
          does: c?.label ?? "",
        },
      });
    }
  }
  return rows;
}

// ------------------------------------------------------------------ editing one cell

export interface EditResult {
  project: ProjectFile;
  error?: string;
  /** set when the step was renamed */
  renamedTo?: string;
}

const clone = (p: ProjectFile): ProjectFile => structuredClone(p);

/**
 * Sets one cell. `action` is the row's action index (-1: the step has no action yet; setting a device adds one;
 * step.actions.length adds an action at the end).
 */
export function setCell(
  project: ProjectFile,
  library: BlockLibrary,
  stepId: string,
  action: number,
  key: ColKey,
  text: string,
): EditResult {
  const value = text.trim();
  const si = project.steps.findIndex((s) => s.id === stepId);
  if (si < 0) return { project, error: `There is no step "${stepId}".` };
  const col = column(key);
  if (col.readOnly) return { project };

  if (key === "id") {
    const id = cleanId(value, "step");
    if (!id) return { project, error: "A step needs a title: letters, digits and _." };
    if (id === stepId) return { project };
    if (project.steps.some((s) => s.id === id)) return { project, error: `There is already a step "${id}".` };
    return { project: renameEverywhere(project, { steps: new Map([[stepId, id]]) }), renamedTo: id };
  }
  const p = clone(project);
  const step = p.steps[si]!;
  if (key === "description") {
    if (value) step.name = value;
    else delete step.name;
    return { project: p };
  }
  if (key === "notes") {
    if (value) step.notes = value;
    else delete step.notes;
    return { project: p };
  }
  if (key === "subsystem") {
    if (!p.subsystems.length) return value ? { project, error: "This machine has no subsystems." } : { project };
    const sub = p.subsystems.find(
      (x) => x.id.toLowerCase() === value.toLowerCase() || (x.name ?? "").toLowerCase() === value.toLowerCase(),
    );
    if (!sub) return { project, error: `There is no subsystem "${value}". Use one of: ${p.subsystems.map((x) => x.id).join(", ")}.` };
    step.subsystem = sub.id;
    return { project: p };
  }
  if (key === "startsWhen") {
    const r = parseStart(p, stepId, value);
    if (r.error) return { project, error: r.error };
    if (r.cond) step.startWhen = r.cond;
    else delete step.startWhen;
    return { project: p };
  }

  // ---- action columns
  if (key === "device") {
    if (!value) {
      if (action >= 0 && action < step.actions.length) step.actions.splice(action, 1);
      return { project: p };
    }
    const b = p.blocks.find((x) => x.id.toLowerCase() === value.toLowerCase());
    if (!b) return { project, error: `There is no device "${value}". Add it on Devices & interlocks first (or import it from Excel).` };
    const def = definitionFor(library, b.type);
    if (!def?.actions.length) return { project, error: `Device "${b.id}" has no actions.` };
    const old = action >= 0 && action < step.actions.length ? callOf(step.actions[action]!) : undefined;
    const oldAction = old ? callTarget(old).action : undefined;
    const act = def.actions.find((a) => a.id === oldAction) ?? def.actions[0]!;
    const next: Exclude<ActionCall, string> = { ...(old ?? {}), do: `${b.id}.${act.id}` };
    if (!act.needsTarget) delete next.to;
    const call = tidy(next);
    if (old) step.actions[action] = call;
    else step.actions.push(call);
    // drop a time / label the new action cannot have
    const info = actionInfo(p, library, call);
    if (!info.timed && typeof call !== "string" && call.time !== undefined) {
      const c = { ...call };
      delete c.time;
      step.actions[old ? action : step.actions.length - 1] = tidy(c);
    }
    return { project: p };
  }
  if (action < 0 || action >= step.actions.length) {
    return value ? { project, error: "Choose the device first." } : { project };
  }
  const c = callOf(step.actions[action]!) as Exclude<ActionCall, string>;
  const info = actionInfo(p, library, c);
  if (key === "action") {
    if (!info.def) return { project, error: "Choose the device first." };
    const act = info.def.actions.find((a) => a.id.toLowerCase() === value.toLowerCase());
    if (!act)
      return { project, error: `${info.t.block} has no action "${value}". It has: ${info.def.actions.map((a) => a.id).join(", ")}.` };
    c.do = `${info.t.block}.${act.id}`;
    if (!act.needsTarget) delete c.to;
    step.actions[action] = tidy(c);
    if (!actionInfo(p, library, c).timed && c.time !== undefined) {
      delete c.time;
      step.actions[action] = tidy(c);
    }
    return { project: p };
  }
  if (key === "to") {
    if (!value) {
      delete c.to;
    } else {
      if (!info.needsTarget) return { project, error: `${info.t.block}.${info.t.action} has no target.` };
      const pos = Object.keys(info.b?.positions ?? {}).find((k) => k.toLowerCase() === value.toLowerCase());
      const mm = Number(value.replace(",", ".").replace(/\s*mm$/i, ""));
      if (pos) c.to = pos;
      else if (Number.isFinite(mm)) c.to = mm;
      else
        return {
          project,
          error: `"${value}" is not a position of ${info.t.block} (${Object.keys(info.b?.positions ?? {}).join(", ") || "none"}) or a number in mm.`,
        };
    }
    step.actions[action] = tidy(c);
    return { project: p };
  }
  if (key === "does") {
    if (value) c.label = value;
    else delete c.label;
    step.actions[action] = tidy(c);
    return { project: p };
  }
  // time, min, max
  const ms = parseSeconds(value);
  if (ms !== undefined && Number.isNaN(ms)) return { project, error: `"${value}" is not a time. Write seconds, e.g. 5.5 (or 500 ms).` };
  if (!info.timed)
    return value
      ? { project, error: `${info.t.block}.${info.t.action} has no set time to change here (its time comes from the device).` }
      : { project };
  const r = rangeOf(c.time);
  if (key === "time") {
    if (ms === undefined) delete c.time;
    else if (!r || (r.min === r.typ && r.max === r.typ)) c.time = ms;
    else c.time = { min: Math.min(r.min, ms), typ: ms, max: Math.max(r.max, ms) };
  } else {
    if (!r) {
      if (ms === undefined) return { project };
      return { project, error: "Give the typical time first." };
    }
    const next = { ...r, [key]: ms ?? r.typ };
    if (next.min > next.typ || next.typ > next.max)
      return { project, error: `Min ≤ time ≤ max: ${secText(next.min)} / ${secText(next.typ)} / ${secText(next.max)} s.` };
    c.time = next.min === next.typ && next.max === next.typ ? next.typ : next;
  }
  step.actions[action] = tidy(c);
  return { project: p };
}

// ------------------------------------------------------------------ adding steps

/** A position on the chart below `after` (or the step above in the list), away from other boxes. */
export function placeBelow(project: ProjectFile, stepId: string): { x: number; y: number } {
  const s = project.steps.find((x) => x.id === stepId)!;
  const deps: string[] = [];
  const visit = (c: Condition) => {
    if ("all" in c) return c.all.forEach(visit);
    if ("any" in c) return c.any.forEach(visit);
    if ("step" in c && c.part !== "previous") deps.push(c.step);
    if ("afterStep" in c && c.part !== "previous") deps.push(c.afterStep);
  };
  if (s.startWhen) visit(s.startWhen);
  const peers = project.steps.filter((x) => x.subsystem === s.subsystem && x.id !== stepId && x.layout);
  const i = project.steps.indexOf(s);
  const above = project.steps
    .slice(0, i)
    .reverse()
    .find((x) => x.subsystem === s.subsystem && x.layout);
  const from = deps.map((d) => peers.find((x) => x.id === d)).find((x) => x) ?? above;
  const at = from?.layout ? { x: from.layout.x, y: from.layout.y + 130 } : { x: 40, y: 30 };
  while (peers.some((x) => Math.abs(x.layout!.x - at.x) < 200 && Math.abs(x.layout!.y - at.y) < 100)) at.y += 130;
  return at;
}

/** Adds a step after `afterId` in the list (at the end when not given), in that step's subsystem. Returns its id. */
export function insertStep(
  project: ProjectFile,
  afterId: string | undefined,
  id: string | undefined,
  subsystem?: string,
): { project: ProjectFile; id: string } {
  const p = clone(project);
  const taken = new Set(p.steps.map((s) => s.id));
  let newId = id ? cleanId(id, "step") : "";
  if (!newId) newId = untitledId(p);
  else if (taken.has(newId)) {
    newId = `${newId}_2`;
    for (let k = 3; taken.has(newId); k++) newId = newId.replace(/_\d+$/, `_${k}`);
  }
  const at = afterId ? p.steps.findIndex((s) => s.id === afterId) : -1;
  const sub = subsystem ?? (at >= 0 ? p.steps[at]!.subsystem : p.subsystems[0]?.id);
  const step: Step = { id: newId, actions: [], ...(sub && p.subsystems.length ? { subsystem: sub } : {}) };
  p.steps.splice(at >= 0 ? at + 1 : p.steps.length, 0, step);
  step.layout = placeBelow(p, newId);
  return { project: p, id: newId };
}

// ------------------------------------------------------------------ paste (text from Excel or the table)

/** Splits tab-separated text (what Excel puts on the clipboard) into rows of cells; handles "quoted" cells. */
export function parseTsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let q = false;
  const t = text.replace(/\r\n?/g, "\n");
  for (let i = 0; i < t.length; i++) {
    const ch = t[i]!;
    if (q) {
      if (ch === '"' && t[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') q = false;
      else cell += ch;
    } else if (ch === '"' && cell === "") q = true;
    else if (ch === "\t") {
      row.push(cell);
      cell = "";
    } else if (ch === "\n") {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else cell += ch;
  }
  if (cell !== "" || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

/** Cells as tab-separated text for the clipboard (Excel pastes it into cells). */
export function toTsv(rows: string[][]): string {
  return rows.map((r) => r.map((c) => (/[\t\n"]/.test(c) ? `"${c.replace(/"/g, '""')}"` : c)).join("\t")).join("\r\n");
}

export interface PasteResult {
  project: ProjectFile;
  problems: string[];
  created: string[];
}

/**
 * Pastes a block of cells at a row and column of the table. Rows below the last one become new steps (a pasted
 * Step column names them). Columns go left to right from `colKey` across `cols` (the columns shown).
 */
export function pasteCells(
  project: ProjectFile,
  library: BlockLibrary,
  rows: Row[],
  at: number,
  colKey: ColKey,
  cols: ColKey[],
  cells: string[][],
  subsystem?: string,
): PasteResult {
  let p = project;
  const problems: string[] = [];
  const created: string[] = [];
  const c0 = cols.indexOf(colKey);
  const targets: { step: string; action: number }[] = rows.map((r) => ({ step: r.step, action: r.action }));
  let lastStep = rows[rows.length - 1]?.step;
  cells.forEach((line, k) => {
    let target = targets[at + k];
    if (!target) {
      const idCol = cols.indexOf("id") - c0;
      const r = insertStep(p, lastStep, idCol >= 0 ? line[idCol] : undefined, subsystem);
      p = r.project;
      created.push(r.id);
      target = { step: r.id, action: -1 };
      targets[at + k] = target;
    }
    lastStep = target.step;
    // id first (renames), then device (creates the action), then the rest
    const order = line.map((text, j) => ({ key: cols[c0 + j], text })).filter((x): x is { key: ColKey; text: string } => !!x.key);
    order.sort((a, b) => (a.key === "id" ? -2 : a.key === "device" ? -1 : 0) - (b.key === "id" ? -2 : b.key === "device" ? -1 : 0));
    for (const { key, text } of order) {
      if (column(key).readOnly) continue;
      if (key === "id" && created.includes(target.step)) continue;
      const action = key === "device" && target.action < 0 && text.trim() ? -1 : target.action;
      const r = setCell(p, library, target.step, action, key, text);
      if (r.error) problems.push(`${target.step}, ${column(key).title}: ${r.error}`);
      p = r.project;
      if (r.renamedTo) target.step = r.renamedTo;
      if (key === "device" && target.action < 0 && text.trim() && !r.error)
        target.action = p.steps.find((s) => s.id === target!.step)!.actions.length - 1;
    }
  });
  return { project: p, problems, created };
}

// ------------------------------------------------------------------ Excel export

export const SHEET_STEPS = "Steps";
const CODE_TITLE = "Condition (do not edit)";
/** Hidden column: the step's (device's) title when exported, so a title changed in Excel is read as a rename. */
const KEY_TITLE = "Key (do not edit)";
export const SHEET_DEVICES = "Devices";
const DEVICE_HEADER = ["Device", "Type", "Actions", "Positions", "Description", "Subsystem", "Shared", "Settings", KEY_TITLE];

/** A device's settings as text: "task_time=1000; extend_time=900/1000/1200; cushion=yes" (as in the app: ms, mm). */
export function settingsText(params: Record<string, RangeInput | boolean>): string {
  return Object.entries(params)
    .map(
      ([k, v]) =>
        `${k}=${typeof v === "boolean" ? (v ? "yes" : "no") : typeof v === "number" ? v : v.min === v.typ && v.typ === v.max ? v.typ : `${v.min}/${v.typ}/${v.max}`}`,
    )
    .join("; ");
}
/** Named positions as text: "home=0; work=2500" (mm). */
export function positionsText(positions: Record<string, number>): string {
  return Object.entries(positions)
    .map(([k, v]) => `${k}=${v}`)
    .join("; ");
}
/** "a=1; b=2/3/4" into pairs; an error names the part it could not read. */
function pairs(text: string): { pairs: [string, string][]; error?: string } {
  const out: [string, string][] = [];
  for (const part of text
    .split(/[;\n]/)
    .map((x) => x.trim())
    .filter(Boolean)) {
    const m = /^([A-Za-z][A-Za-z0-9_]*)\s*[=:]\s*(.+)$/.exec(part);
    if (!m) return { pairs: out, error: `"${part}" is not name=value` };
    out.push([m[1]!, m[2]!.trim()]);
  }
  return { pairs: out };
}
/** "1000", "900/1000/1200" (min/typ/max) into a value; undefined if not numbers in order. */
function rangeFrom(text: string): RangeInput | undefined {
  const n = text.split("/").map((x) => Number(x.trim()));
  if (!n.every((x) => Number.isFinite(x) && x >= 0)) return undefined;
  if (n.length === 1) return n[0]!;
  if (n.length === 3 && n[0]! <= n[1]! && n[1]! <= n[2]!) return { min: n[0]!, typ: n[1]!, max: n[2]! };
  return undefined;
}
/** Replaces whole ids in a text (Starts when typed with the old titles). */
function renameInText(text: string, renames: Map<string, string>): string {
  if (!renames.size) return text;
  const re = new RegExp(
    `(?<![A-Za-z0-9_])(${[...renames.keys()].map((k) => k.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})(?![A-Za-z0-9_])`,
    "g",
  );
  return text.replace(re, (m) => renames.get(m) ?? m);
}

/** The whole machine as an Excel workbook: Steps (one row per action, in list order), Devices, and a Help sheet. */
export function exportWorkbook(
  project: ProjectFile,
  library: BlockLibrary,
  appVersion: string,
  /** from the last run (left out when there is none, or the machine changed since): when each step started, ms */
  starts?: Map<string, number>,
): Uint8Array {
  // list order (as in the step table), subsystem by subsystem: an empty Starts when means the row above
  const order: string[] = [];
  for (const sub of project.subsystems) order.push(...project.steps.filter((s) => s.subsystem === sub.id).map((s) => s.id));
  for (const s of project.steps) if (!order.includes(s.id)) order.push(s.id);
  const rows = tableRows(project, library, order);
  // columns from a run: Start (s) when a run is given (for reading; not read back); the others are not exported
  const cols = COLUMNS.filter(
    (c) => (!RUN_COLUMNS.includes(c.key) || (c.key === "start" && starts)) && (c.key !== "subsystem" || project.subsystems.length),
  );
  const header: Cell[] = [...cols.map((c) => c.title), CODE_TITLE, KEY_TITLE];
  const num = (k: ColKey, v: string): Cell =>
    ["time", "min", "max"].includes(k) && v !== "" && Number.isFinite(Number(v)) ? Number(v) : v;
  const body: Cell[][] = rows.map((r) => {
    const s = project.steps[r.stepIndex]!;
    const startOf = (): Cell => {
      const ms = r.first ? starts?.get(s.id) : undefined;
      return ms === undefined ? "" : Math.round(ms / 100) / 10;
    };
    return [
      ...cols.map((c) => (c.key === "start" ? startOf() : num(c.key, r.cells[c.key]))),
      r.first && r.complexStart && s.startWhen ? JSON.stringify(s.startWhen) : "",
      r.first ? s.id : "",
    ];
  });
  const devices = project.blocks.map((b) => {
    const def = definitionFor(library, b.type);
    return [
      b.id,
      def?.name ?? b.type,
      (def?.actions ?? []).map((a) => a.id).join(", "),
      positionsText(b.positions ?? {}),
      b.label ?? "",
      b.subsystem ?? "",
      b.shared ? "yes" : "",
      settingsText(b.params),
      b.id,
    ];
  });
  const col = (k: ColKey) => cols.findIndex((c) => c.key === k);
  const steps: SheetOut = {
    name: SHEET_STEPS,
    header: true,
    rows: [header, ...body],
    widths: [...cols.map((c) => c.xl), 30, 14],
    greyCols: [col("no"), ...(starts ? [col("start")] : []), cols.length],
    hiddenCols: [cols.length + 1],
    lists: [
      ...(project.blocks.length ? [{ col: col("device"), source: `Devices!$A$2:$A$${project.blocks.length + 1}` }] : []),
      ...(project.subsystems.length ? [{ col: col("subsystem"), source: project.subsystems.map((s) => s.id) }] : []),
    ],
  };
  const help: Cell[][] = [
    [`${project.name}: steps exported from Automation Timing Simulator ${appVersion}`],
    [""],
    ["How to use this sheet"],
    ["One row per action. A step with several actions has more rows: leave Step empty on the extra rows."],
    ["Import it back with Step table > Import from Excel. Steps are matched by Step: changed ones are updated, new ones added."],
    ...(starts
      ? [
          [
            "Start (s) (grey) is from the last run: when each step started in a steady cycle, counted from the end of the previous cycle. For reading only; it is not read back.",
          ],
        ]
      : []),
    [
      "Renaming: type a new title in Step (or Device on the Devices sheet). A hidden column keeps the old one, so the import renames it everywhere, also in Starts when.",
    ],
    [
      "Devices sheet: Description, Subsystem, Shared (yes / empty), Positions (home=0; work=2500, mm) and Settings (task_time=1000; extend_time=900/1000/1200, ms) are read back. A new row with a Type (as in the Type column) adds a device. Actions is for reference only.",
    ],
    [
      "Columns you delete from the sheet are left as they are in the machine. Steps missing from the sheet are kept unless you choose to delete them.",
    ],
    ["Times are in seconds. Empty Time: the device's own value. Min / Max are optional."],
    ["Device: a device from the Devices sheet. A new name becomes a new Robot / task resource on import."],
    [""],
    ["Starts when (examples)"],
    ["RB1_toL done", "starts when step RB1_toL is done (this cycle)"],
    ["RB1_inn started + 8 s", "8 s after RB1_inn starts"],
    ["unload done (previous cycle)", "step unload is done for the part ahead"],
    ["previous cycle complete", "the cycle-complete step is done for the previous cycle"],
    ["A done and B done", "both (use only and, or only or, in one cell)"],
    ["Clamp.extend.clear_for_motion", "a moment of an action"],
    ["Clamp is extended", "a device state"],
    ["(empty)", "after the step above it (same subsystem)"],
    [""],
    [
      `Conditions too complex for text (NOT, positions, mixed and / or) are shown as a sentence, with the exact condition in "${CODE_TITLE}". Leave both as they are, or replace the sentence with simple text.`,
    ],
  ];
  return writeXlsx([
    steps,
    {
      name: SHEET_DEVICES,
      header: true,
      rows: [DEVICE_HEADER, ...devices],
      widths: [18, 24, 30, 24, 40, 14, 8, 60, 14],
      greyCols: [2],
      hiddenCols: [8],
      ...(project.subsystems.length ? { lists: [{ col: 5, source: project.subsystems.map((x) => x.id) }] } : {}),
    },
    { name: "Help", rows: help, widths: [40, 60] },
  ]);
}

// ------------------------------------------------------------------ Excel import

const HEADER_ALIASES: Record<string, ColKey | "code" | "key"> = {
  no: "no",
  "#": "no",
  number: "no",
  subsystem: "subsystem",
  step: "id",
  id: "id",
  "step id": "id",
  title: "id",
  description: "description",
  name: "description",
  device: "device",
  block: "device",
  resource: "device",
  action: "action",
  to: "to",
  target: "to",
  position: "to",
  time: "time",
  "set time": "time",
  typ: "time",
  "time typ": "time",
  min: "min",
  "time min": "min",
  max: "max",
  "time max": "max",
  does: "does",
  label: "does",
  task: "does",
  "starts when": "startsWhen",
  "start when": "startsWhen",
  startwhen: "startsWhen",
  "starts after": "startsWhen",
  notes: "notes",
  note: "notes",
  "condition do not edit": "code",
  condition: "code",
  "key do not edit": "key",
  key: "key",
};
const normHeader = (h: string) =>
  h
    .toLowerCase()
    .replace(/\(.*?\)/g, " ")
    .replace(/[^a-z#]+/g, " ")
    .trim();

export interface ImportResult {
  project: ProjectFile;
  created: string[];
  updated: string[];
  newDevices: string[];
  /** steps of the machine not in the sheet (kept) */
  missing: string[];
  problems: string[];
  /** steps renamed in the sheet, "old -> new" */
  renamed: string[];
}

/** The columns a header row names, or an error if it has no Step column. */
export function headerColumns(header: string[]): { cols: (ColKey | "code" | "key" | undefined)[]; error?: string } {
  const cols = header.map((h) => HEADER_ALIASES[normHeader(h)]);
  if (!cols.includes("id"))
    return {
      cols,
      error:
        'No "Step" column found. The first row of the sheet must have the column titles (Step, Device, Action, Set time (s), Starts when...).',
    };
  return { cols };
}

/**
 * Brings rows from Excel into the machine. Steps are matched by Step: changed fields are updated, new steps are
 * added after the step above them in the sheet. Only the columns in the sheet are changed. Devices not in the
 * machine become Robot / task resources. Steps not in the sheet are listed in `missing` and kept.
 */
export function importRows(
  project: ProjectFile,
  library: BlockLibrary,
  config: DefaultsFile | undefined,
  rows: string[][],
  /** devices renamed on the Devices sheet (read first): old names in Device and Starts when cells follow */
  deviceRenames: Map<string, string> = new Map(),
): ImportResult {
  const problems: string[] = [];
  const created: string[] = [];
  const updated: string[] = [];
  const newDevices: string[] = [];
  const hi = rows.findIndex((r) => r.some((c) => c.trim()));
  if (hi < 0) return { project, created, updated, newDevices, missing: [], problems: ["The sheet is empty."], renamed: [] };
  const { cols, error } = headerColumns(rows[hi]!);
  if (error) return { project, created, updated, newDevices, missing: [], problems: [error], renamed: [] };
  const has = (k: ColKey | "code" | "key") => cols.includes(k);
  const rawVal = (r: string[], k: ColKey | "code" | "key") => {
    const i = cols.indexOf(k);
    return i >= 0 ? (r[i] ?? "").trim() : undefined;
  };
  // names typed with the old titles of renamed things follow the rename (filled in below for steps)
  const textRenames = new Map(deviceRenames);
  const val = (r: string[], k: ColKey | "code" | "key") => {
    const v = rawVal(r, k);
    if (v === undefined || !textRenames.size) return v;
    if (k === "device") return [...deviceRenames].find(([o]) => o.toLowerCase() === v.toLowerCase())?.[1] ?? v;
    return k === "startsWhen" ? renameInText(v, textRenames) : v;
  };
  // group lines into steps: a line with a Step starts one, a line without Step but with action cells adds an action
  interface SheetStep {
    id: string;
    line: number;
    first: string[];
    actions: { line: number; cells: string[] }[];
  }
  const sheet: SheetStep[] = [];
  rows.slice(hi + 1).forEach((r, k) => {
    const line = hi + 2 + k;
    if (!r.some((c) => (c ?? "").trim())) return;
    const id = val(r, "id") ?? "";
    const actionCells = (["device", "action", "to", "time", "min", "max", "does"] as ColKey[]).some((c) => val(r, c));
    if (id) sheet.push({ id, line, first: r, actions: actionCells || has("device") ? [{ line, cells: r }] : [] });
    else if (sheet.length && actionCells) sheet[sheet.length - 1]!.actions.push({ line, cells: r });
    else if (actionCells) problems.push(`Row ${line}: an action with no step above it; skipped.`);
  });
  const seen = new Map<string, number>();
  for (const s of sheet) {
    const id = cleanId(s.id, "step");
    if (seen.has(id)) problems.push(`Row ${s.line}: step "${id}" is also on row ${seen.get(id)}; the later row wins.`);
    seen.set(id, s.line);
  }

  let p = clone(project);
  // renamed steps: the hidden Key column holds the title the step had when exported
  const renamed: string[] = [];
  const skip = new Set<SheetStep>();
  if (has("key")) {
    const exists = (id: string) => p.steps.some((x) => x.id === id);
    const claimed = new Set<string>();
    for (const s of sheet) if (val(s.first, "key") === cleanId(s.id, "step")) claimed.add(cleanId(s.id, "step"));
    const wanted = new Map<string, string>();
    for (const s of sheet) {
      const k = val(s.first, "key") ?? "";
      const t = cleanId(s.id, "step");
      // a copied row (its key already taken) is a new step
      if (!k || !t || k === t || claimed.has(k) || !exists(k)) continue;
      claimed.add(k);
      wanted.set(k, t);
    }
    const targets = new Map<string, string>();
    for (const [k, t] of wanted) {
      const s = sheet.find((x) => val(x.first, "key") === k && cleanId(x.id, "step") === t)!;
      if ((exists(t) && !wanted.has(t)) || targets.has(t)) {
        problems.push(`Row ${s.line}: cannot rename step "${k}" to "${t}": there is already a step "${t}". Row skipped.`);
        skip.add(s);
        continue;
      }
      targets.set(t, k);
    }
    const map = new Map([...targets].map(([t, k]) => [k, t]));
    if (map.size) {
      p = renameEverywhere(p, { steps: map });
      for (const [k, t] of map) {
        renamed.push(`${k} -> ${t}`);
        textRenames.set(k, t);
      }
    }
  }
  // devices the machine does not have: not made up here; their rows keep the name and show yellow (add the device
  // on the Devices sheet with a Type, or on Devices & interlocks)
  const unknownDevices = new Set<string>();
  let prev: string | undefined;
  const setStep = (stepId: string, action: number, key: ColKey, text: string, line: number) => {
    const r = setCell(p, library, stepId, action, key, text);
    if (r.error) problems.push(`Row ${line} (${stepId}), ${column(key).title}: ${r.error}`);
    else p = r.project;
  };
  for (const s of sheet) {
    if (skip.has(s)) continue;
    const id = cleanId(s.id, "step");
    if (!id) {
      problems.push(`Row ${s.line}: "${s.id}" cannot be a step title; skipped.`);
      continue;
    }
    let exists = p.steps.some((x) => x.id === id);
    const before = JSON.stringify(p.steps.find((x) => x.id === id));
    if (!exists) {
      const sub = val(s.first, "subsystem");
      const subId = p.subsystems.find(
        (x) => x.id.toLowerCase() === (sub ?? "").toLowerCase() || (x.name ?? "").toLowerCase() === (sub ?? "").toLowerCase(),
      )?.id;
      const r = insertStep(p, prev, id, subId);
      p = r.project;
      created.push(r.id);
      exists = true;
    }
    for (const k of ["subsystem", "description", "notes"] as ColKey[]) {
      const v = val(s.first, k);
      if (v !== undefined && !(k === "subsystem" && !p.subsystems.length)) setStep(id, -1, k, v, s.line);
    }
    // actions: rebuilt from the sheet when it has a Device column; an action's own start condition is kept
    if (has("device")) {
      const step = p.steps.find((x) => x.id === id)!;
      const old = step.actions.map(callOf);
      p = clone(p);
      p.steps.find((x) => x.id === id)!.actions = [];
      s.actions.forEach((a, i) => {
        const dev = val(a.cells, "device") ?? "";
        if (!dev) return;
        if (!p.blocks.some((b) => b.id.toLowerCase() === dev.toLowerCase())) {
          const actName = (val(a.cells, "action") ?? (old[i] ? callTarget(old[i]!).action : "")).trim();
          const devId = cleanId(dev, "block");
          if (!devId || !/^[a-z][a-z0-9_]*$/.test(actName)) {
            problems.push(`Row ${a.line} (${id}): device "${dev}" is not in the machine, and the row has no action; not added.`);
            return;
          }
          unknownDevices.add(devId);
          p = clone(p);
          const lbl = val(a.cells, "does");
          const to = val(a.cells, "to");
          p.steps
            .find((x) => x.id === id)!
            .actions.push(
              tidy({
                do: `${devId}.${actName}`,
                ...(lbl ? { label: lbl } : {}),
                ...(to ? { to: Number.isFinite(Number(to)) ? Number(to) : to } : {}),
              }),
            );
          return;
        }
        const r = setCell(p, library, id, -1, "device", dev);
        if (r.error) {
          problems.push(`Row ${a.line} (${id}), Device: ${r.error}`);
          return;
        }
        p = r.project;
        const ai = p.steps.find((x) => x.id === id)!.actions.length - 1;
        for (const k of ["action", "to", "time", "min", "max", "does"] as ColKey[]) {
          const v = val(a.cells, k);
          if (v === undefined) {
            // column not in the sheet: keep what the matching old action had
            const o = old[i];
            if (!o || callTarget(o).block !== callTarget(p.steps.find((x) => x.id === id)!.actions[ai]!).block) continue;
            const keep = k === "action" ? callTarget(o).action : k === "to" ? o.to : k === "does" ? o.label : undefined;
            if (keep !== undefined) setStep(id, ai, k, String(keep), a.line);
            if (k === "time" && o.time !== undefined) {
              p = clone(p);
              const c = callOf(p.steps.find((x) => x.id === id)!.actions[ai]!) as Exclude<ActionCall, string>;
              c.time = o.time;
              p.steps.find((x) => x.id === id)!.actions[ai] = tidy(c);
            }
            continue;
          }
          if (k === "action" && !v) continue;
          if (k === "time" && !v && (val(a.cells, "min") || val(a.cells, "max"))) continue;
          setStep(id, ai, k, v, a.line);
        }
        const o = old[i];
        const now = callOf(p.steps.find((x) => x.id === id)!.actions[ai]!);
        if (o?.startWhen && o.do === now.do) {
          p = clone(p);
          p.steps.find((x) => x.id === id)!.actions[ai] = tidy({ ...now, startWhen: o.startWhen });
        }
      });
    }
    if (!has("device")) {
      // no Device column: the action cells change the step's actions in order
      s.actions.forEach((a, i) => {
        if (i >= p.steps.find((x) => x.id === id)!.actions.length) {
          problems.push(`Row ${a.line} (${id}): no action ${i + 1} to change (add a Device column to add actions).`);
          return;
        }
        for (const k of ["action", "to", "time", "min", "max", "does"] as ColKey[]) {
          const v = val(a.cells, k);
          if (v === undefined || (k === "action" && !v)) continue;
          if (k === "time" && !v && (val(a.cells, "min") || val(a.cells, "max"))) continue;
          setStep(id, i, k, v, a.line);
        }
      });
    }
    const sw = val(s.first, "startsWhen");
    if (sw !== undefined) {
      const parsed = parseStart(p, id, sw);
      const code = val(s.first, "code");
      if (!parsed.error) setStep(id, -1, "startsWhen", sw, s.line);
      else if (code) {
        try {
          const c = ConditionSchema.parse(JSON.parse(code));
          p = clone(p);
          p.steps.find((x) => x.id === id)!.startWhen = c;
        } catch {
          problems.push(
            `Row ${s.line} (${id}), Starts when: ${parsed.error} The "${CODE_TITLE}" cell is not a valid condition either; kept as it was.`,
          );
        }
      } else {
        const cur = p.steps.find((x) => x.id === id)!.startWhen;
        if (!(cur && describeCondition(cur) === sw)) problems.push(`Row ${s.line} (${id}), Starts when: ${parsed.error} Kept as it was.`);
      }
    }
    if (!created.includes(id) && before !== undefined && JSON.stringify(p.steps.find((x) => x.id === id)) !== before) updated.push(id);
    prev = id;
  }
  const inSheet = new Set(sheet.map((s) => cleanId(s.id, "step")));
  // a step whose rename was refused is still in the sheet: not offered for deletion
  for (const s of skip) inSheet.add(val(s.first, "key") ?? "");
  const missing = p.steps.filter((s) => !inSheet.has(s.id)).map((s) => s.id);
  if (unknownDevices.size)
    problems.push(
      `Not in the machine (rows kept, shown yellow): ${[...unknownDevices].join(", ")}. Add them on the Devices sheet with a Type, or on Devices & interlocks.`,
    );
  return { project: p, created, updated, newDevices, missing, problems, renamed };
}

/** Keeps a device name that is not in the machine on an action (shown yellow until the device exists). */
export function setUnknownDevice(
  project: ProjectFile,
  stepId: string,
  action: number,
  name: string,
): { project: ProjectFile; error?: string } {
  const id = cleanId(name, "block");
  if (!id) return { project, error: `"${name}" cannot be a device name.` };
  const p = clone(project);
  const step = p.steps.find((x) => x.id === stepId);
  if (!step || action < 0 || action >= step.actions.length) return { project, error: "No such action." };
  const old = callOf(step.actions[action]!);
  step.actions[action] = tidy({ ...old, do: `${id}.${callTarget(old).action}` });
  return { project: p };
}

/** Adds an action (device and action both chosen) at the end of a step. */
export function addActionTo(
  project: ProjectFile,
  library: BlockLibrary,
  stepId: string,
  device: string,
  action: string,
): { project: ProjectFile; error?: string } {
  const a = setCell(project, library, stepId, -1, "device", device);
  if (a.error) return { project, error: a.error };
  const idx = a.project.steps.find((x) => x.id === stepId)!.actions.length - 1;
  const b = setCell(a.project, library, stepId, idx, "action", action);
  if (b.error) return { project, error: b.error };
  return { project: b.project };
}

/**
 * Deletes table rows: a row is one action of a step. The actions of the rows go; a step whose rows are all
 * deleted (or that has no actions) goes as a whole, with the lines to it.
 */
export function deleteRows(
  project: ProjectFile,
  rows: { step: string; action: number }[],
): { project: ProjectFile; steps: string[]; actions: number } {
  const byStep = new Map<string, Set<number>>();
  for (const r of rows) byStep.set(r.step, (byStep.get(r.step) ?? new Set()).add(r.action));
  const steps: string[] = [];
  let actions = 0;
  const p = clone(project);
  for (const [id, set] of byStep) {
    const s = p.steps.find((x) => x.id === id);
    if (!s) continue;
    const all = s.actions.length === 0 || s.actions.every((_, i) => set.has(i));
    if (all) {
      steps.push(id);
      continue;
    }
    for (const i of [...set].filter((i) => i >= 0).sort((a, b) => b - a)) {
      s.actions.splice(i, 1);
      actions++;
    }
  }
  return { project: steps.length ? removeSteps(p, steps) : p, steps, actions };
}

/** Removes steps (after an import, the ones not in the sheet, when asked). */
export function removeSteps(project: ProjectFile, ids: string[]): ProjectFile {
  return { ...project, steps: project.steps.filter((s) => !ids.includes(s.id)) };
}

// ------------------------------------------------------------------ Excel import: Devices sheet

export interface DeviceImportResult {
  project: ProjectFile;
  /** old name -> new name */
  renames: Map<string, string>;
  created: string[];
  updated: string[];
  /** devices of the machine not on the sheet (kept) */
  missing: string[];
  problems: string[];
}

/**
 * The Devices sheet back into the machine. Devices are matched by the hidden Key column (the name they had when
 * exported), else by Device: a changed Device is a rename (everywhere). Description, Subsystem, Shared, Positions and
 * Settings are read when their column is there; Type and Actions are not changed. A new row adds a device of its Type.
 */
export function importDevices(
  project: ProjectFile,
  library: BlockLibrary,
  config: DefaultsFile | undefined,
  rows: string[][],
): DeviceImportResult {
  const problems: string[] = [];
  const created: string[] = [];
  const updated: string[] = [];
  const renames = new Map<string, string>();
  const hi = rows.findIndex((r) => r.some((c) => c.trim()));
  const none = { project, renames, created, updated, missing: [], problems };
  if (hi < 0) return none;
  const norm = (h: string) => normHeader(h);
  const head = rows[hi]!.map(norm);
  const ix = (name: string) => head.indexOf(norm(name));
  if (ix("Device") < 0) return { ...none, problems: ['Devices sheet: no "Device" column; not read.'] };
  const get = (r: string[], name: string) => (ix(name) >= 0 ? (r[ix(name)] ?? "").trim() : undefined);
  let p = clone(project);
  const byLower = (id: string) => p.blocks.find((b) => b.id.toLowerCase() === id.toLowerCase());
  const lines = rows
    .slice(hi + 1)
    .map((r, k) => ({ r, line: hi + 2 + k }))
    .filter(({ r }) => r.some((c) => (c ?? "").trim()));
  // ---- renames first (all at once, so two devices may swap names)
  const claimed = new Set<string>();
  for (const { r } of lines) {
    const key = get(r, "Key") ?? "";
    if (key && key === cleanId(get(r, "Device") ?? "", "block")) claimed.add(key);
  }
  const wanted = new Map<string, { to: string; line: number }>();
  for (const { r, line } of lines) {
    const key = get(r, "Key") ?? "";
    const to = cleanId(get(r, "Device") ?? "", "block");
    if (!key || !to || key === to || claimed.has(key) || !p.blocks.some((b) => b.id === key)) continue;
    claimed.add(key);
    wanted.set(key, { to, line });
  }
  const taken = new Set<string>();
  const refused = new Set<string>();
  for (const [key, { to, line }] of [...wanted]) {
    const clash = p.blocks.some((b) => b.id === to) && !wanted.has(to);
    if (clash || taken.has(to)) {
      problems.push(`Devices row ${line}: cannot rename "${key}" to "${to}": there is already a device "${to}". Kept as "${key}".`);
      wanted.delete(key);
      refused.add(key);
      continue;
    }
    taken.add(to);
  }
  for (const [key, { to }] of wanted) renames.set(key, to);
  if (renames.size) p = renameEverywhere(p, { blocks: renames });
  // ---- each row: the device it names (after renames), or a new one
  const seen = new Set<string>();
  for (const { r, line } of lines) {
    const key = get(r, "Key") ?? "";
    const name = cleanId(get(r, "Device") ?? "", "block");
    if (!name) {
      problems.push(`Devices row ${line}: "${get(r, "Device")}" cannot be a device name; skipped.`);
      continue;
    }
    // the rename was refused: leave this row alone
    if (key && key !== name && refused.has(key)) continue;
    let b = byLower(name);
    if (seen.has(name.toLowerCase())) {
      problems.push(`Devices row ${line}: device "${name}" is on the sheet twice; the first row counts.`);
      continue;
    }
    seen.add(name.toLowerCase());
    const before = b ? JSON.stringify(b) : undefined;
    if (!b) {
      const typeText = (get(r, "Type") ?? "").toLowerCase();
      const defs = [...library.blocks.values()];
      const def =
        defs
          .filter((d) => d.name.toLowerCase() === typeText || d.type.toLowerCase() === typeText || `${d.type}@${d.version}` === typeText)
          .sort((a, b2) => b2.version - a.version)[0] ??
        (typeText ? undefined : defs.filter((d) => d.type === "robot").sort((a, b2) => b2.version - a.version)[0]);
      if (!def) {
        problems.push(`Devices row ${line}: type "${get(r, "Type")}" is not a device type here; "${name}" not added.`);
        continue;
      }
      b = placeBlock(
        def,
        config,
        p.blocks.map((x) => x.id),
      );
      b.id = name;
      const last = p.blocks[p.blocks.length - 1]?.layout;
      b.layout = { x: (last?.x ?? -300) + 300, y: last?.y ?? 0 };
      p.blocks.push(b);
      created.push(name);
    } else if (
      get(r, "Type") &&
      definitionFor(library, b.type) &&
      ![definitionFor(library, b.type)!.name.toLowerCase(), b.type.toLowerCase()].includes(get(r, "Type")!.toLowerCase())
    ) {
      problems.push(
        `Devices row ${line} (${b.id}): the Type cannot be changed by import; kept as ${definitionFor(library, b.type)!.name}.`,
      );
    }
    const def = definitionFor(library, b.type);
    const desc = get(r, "Description");
    if (desc !== undefined) {
      if (desc) b.label = desc;
      else delete b.label;
    }
    const sub = get(r, "Subsystem");
    if (sub !== undefined && p.subsystems.length) {
      const s = p.subsystems.find((x) => x.id.toLowerCase() === sub.toLowerCase() || (x.name ?? "").toLowerCase() === sub.toLowerCase());
      if (!sub) delete b.subsystem;
      else if (s) b.subsystem = s.id;
      else problems.push(`Devices row ${line} (${b.id}): no subsystem "${sub}"; kept as it was.`);
    }
    const shared = get(r, "Shared");
    if (shared !== undefined) {
      if (/^(yes|y|true|1|x)$/i.test(shared)) b.shared = true;
      else if (!shared || /^(no|n|false|0)$/i.test(shared)) delete b.shared;
      else problems.push(`Devices row ${line} (${b.id}), Shared: "${shared}" is not yes or no; kept as it was.`);
    }
    const pos = get(r, "Positions");
    if (pos !== undefined) {
      const pr = pairs(pos);
      const vals = pr.pairs.map(([k, v]) => [k, Number(v)] as const);
      const bad = vals.find(([, v]) => !Number.isFinite(v));
      if (pr.error || bad)
        problems.push(`Devices row ${line} (${b.id}), Positions: ${pr.error ?? `"${bad![0]}" is not a number of mm`}; kept as they were.`);
      else if (pos.includes("=") || pos.includes(":") || !pos) b.positions = Object.fromEntries(vals);
      // (an older sheet lists names only: "home, work"; left as it is)
    }
    const set = get(r, "Settings");
    if (set !== undefined && set) {
      const pr = pairs(set);
      if (pr.error) problems.push(`Devices row ${line} (${b.id}), Settings: ${pr.error}; kept as they were.`);
      else
        for (const [k, v] of pr.pairs) {
          const pd = def?.params.find((x) => x.id === k);
          if (!pd) {
            problems.push(`Devices row ${line} (${b.id}), Settings: "${k}" is not a setting of ${def?.name ?? b.type}.`);
            continue;
          }
          if (pd.kind === "bool") {
            if (/^(yes|true|1|on)$/i.test(v)) b.params[k] = true;
            else if (/^(no|false|0|off)$/i.test(v)) b.params[k] = false;
            else problems.push(`Devices row ${line} (${b.id}), Settings: ${k} must be yes or no.`);
            continue;
          }
          const rv = rangeFrom(v);
          if (rv === undefined)
            problems.push(`Devices row ${line} (${b.id}), Settings: ${k}=${v} is not a number or min/typ/max in order.`);
          else b.params[k] = rv;
        }
    }
    if (before !== undefined && JSON.stringify(b) !== before) updated.push(b.id);
  }
  const onSheet = new Set(lines.map(({ r }) => cleanId(get(r, "Device") ?? "", "block").toLowerCase()));
  for (const { r } of lines) if (get(r, "Key")) onSheet.add(get(r, "Key")!.toLowerCase());
  const missing = p.blocks.filter((b) => !onSheet.has(b.id.toLowerCase())).map((b) => b.id);
  return { project: p, renames, created, updated, missing, problems };
}

export interface WorkbookImportResult extends ImportResult {
  devices?: DeviceImportResult;
}

/**
 * A workbook back into the machine: the Devices sheet first (renames, settings, new devices), then the Steps sheet
 * (or the first sheet with a Step column).
 */
export function importWorkbook(
  project: ProjectFile,
  library: BlockLibrary,
  config: DefaultsFile | undefined,
  sheets: { name: string; rows: string[][] }[],
): WorkbookImportResult {
  const devSheet = sheets.find((x) => x.name === SHEET_DEVICES);
  const devices = devSheet ? importDevices(project, library, config, devSheet.rows) : undefined;
  const stepsSheet =
    sheets.find((x) => x.name === SHEET_STEPS) ??
    sheets.find((x) => x !== devSheet && !headerColumns(x.rows.find((r) => r.some((c) => c.trim())) ?? []).error);
  const base = devices?.project ?? project;
  const steps = stepsSheet
    ? importRows(base, library, config, stepsSheet.rows, devices?.renames)
    : {
        project: base,
        created: [],
        updated: [],
        newDevices: [],
        missing: [],
        problems: ["No Steps sheet (a sheet with a Step column) found."],
        renamed: [],
      };
  return { ...steps, ...(devices ? { devices, problems: [...devices.problems, ...steps.problems] } : {}) };
}
