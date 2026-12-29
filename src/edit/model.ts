import { stringify, parseDocument, isMap, isScalar, isSeq, Scalar, visit } from "yaml";
import type { BlockDefinition } from "../schema/block.js";
import type { DefaultsFile } from "../schema/config.js";
import type { Condition } from "../schema/condition.js";
import type { ActionCall, BlockInstance, Handoff, ProjectFile, Step } from "../schema/project.js";
import type { RangeInput } from "../schema/time.js";

/**
 * Pure editing functions used by the editor (no file system, so they also run in the app window).
 */

/** A new, empty project with today's company PLC values. */
export function newProject(name: string, config: DefaultsFile | undefined, appVersion: string): ProjectFile {
  return {
    format: "ats-project",
    formatVersion: 1,
    savedWith: appVersion,
    name,
    plc: { ...(config?.plc ?? {}) },
    simulation: { parts: 12, nextCycleStarts: "afterCycle" },
    blocks: [],
    signals: {},
    steps: [{ id: "step_1", actions: [], layout: { x: 0, y: 0 }, partLoaded: true, partComplete: true }],
    rules: [],
    subsystems: [],
    buffers: [],
  };
}

/** A unique id from a base, e.g. Cylinder, Cylinder_2, Cylinder_3. */
export function uniqueId(base: string, taken: Iterable<string>): string {
  const used = new Set(taken);
  if (!used.has(base)) return base;
  for (let n = 2; ; n++) if (!used.has(`${base}_${n}`)) return `${base}_${n}`;
}

/** Turns a block type like pneumatic_cylinder into an id like PneumaticCylinder. */
export function idFromType(type: string): string {
  return type
    .split("_")
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join("");
}

/**
 * A block placed on the machine gets every value in full, from the company defaults as they are now
 * (or the block's own default). Changing the company defaults later never changes it.
 */
export function placeBlock(
  def: BlockDefinition,
  config: DefaultsFile | undefined,
  taken: Iterable<string>,
  layout?: { x: number; y: number },
): BlockInstance {
  const params: Record<string, RangeInput | boolean> = {};
  for (const p of def.params) {
    const v = config?.blocks[def.type]?.[p.id] ?? p.default;
    if (v !== undefined) params[p.id] = typeof v === "object" ? { ...v } : v;
  }
  return {
    id: uniqueId(idFromType(def.type), taken),
    type: `${def.type}@${def.version}`,
    params,
    positions: def.axis ? { home: 0 } : {},
    ...(def.axis ? { startPosition: "home" } : {}),
    interlocks: [],
    ...(layout ? { layout } : {}),
  };
}

/** A new step's title until the user types one (shown blank and flagged in the step table). */
export const UNTITLED = /^untitled_\d+$/;
export const isUntitled = (id: string) => UNTITLED.test(id);
export function untitledId(project: ProjectFile): string {
  const taken = new Set(project.steps.map((s) => s.id));
  let n = 1;
  while (taken.has(`untitled_${n}`)) n++;
  return `untitled_${n}`;
}

/** A new step: no values filled in; its title is a placeholder (untitled_N) until the user types one. */
export function newStep(project: ProjectFile, layout?: { x: number; y: number }): Step {
  return { id: untitledId(project), actions: [], ...(layout ? { layout } : {}) };
}

/**
 * Turns what someone typed into a valid id, so renaming never silently fails:
 * letters, digits and _ ("Move home" -> Move_home, "Clamp-Left" -> Clamp_Left); a leading digit gets s_ (steps) or X_.
 * Returns "" if nothing usable is left.
 */
export function cleanId(text: string, kind: "step" | "block" | "signal"): string {
  let s = text
    .trim()
    .replace(/[\s\-./]+/g, "_")
    .replace(/[^A-Za-z0-9_]/g, "")
    .replace(/_+/g, "_")
    .replace(/^_+|_+$/g, "");
  if (s && !/^[A-Za-z]/.test(s)) s = (kind === "step" ? "s_" : "X_") + s;
  return s;
}

// ---------------------------------------------------------------- renaming

/**
 * For machines made with both a title (id) and a name: each step's name and each device's label becomes its id
 * (cleaned up, renamed everywhere) and the name is cleared. Two with the same name become Name and Name_2.
 */
export function namesToTitles(project: ProjectFile): { project: ProjectFile; changed: string[]; kept: string[] } {
  const steps = new Map<string, string>();
  const blocks = new Map<string, string>();
  const changed: string[] = [];
  const kept: string[] = [];
  const takenSteps = new Set(project.steps.map((s) => s.id));
  for (const s of project.steps) {
    if (!s.name || s.name === s.id) continue;
    const clean = cleanId(s.name, "step");
    if (!clean) {
      kept.push(s.id);
      continue;
    }
    // two with the same name: the second becomes Name_2
    const to =
      clean === s.id
        ? clean
        : uniqueId(
            clean,
            [...takenSteps].filter((x) => x !== s.id),
          );
    takenSteps.delete(s.id);
    takenSteps.add(to);
    if (to !== s.id) steps.set(s.id, to);
    changed.push(to);
  }
  const takenBlocks = new Set(project.blocks.map((b) => b.id));
  for (const b of project.blocks) {
    if (!b.label || b.label === b.id) continue;
    const clean = cleanId(b.label, "block");
    if (!clean) {
      kept.push(b.id);
      continue;
    }
    // two with the same name: the second becomes Name_2
    const to =
      clean === b.id
        ? clean
        : uniqueId(
            clean,
            [...takenBlocks].filter((x) => x !== b.id),
          );
    takenBlocks.delete(b.id);
    takenBlocks.add(to);
    if (to !== b.id) blocks.set(b.id, to);
    changed.push(to);
  }
  const renamed = renameEverywhere(project, { steps, blocks });
  const done = new Set(changed);
  return {
    project: {
      ...renamed,
      steps: renamed.steps.map(({ name, ...s }) => (done.has(s.id) || !name ? s : { ...s, name })),
      blocks: renamed.blocks.map(({ label, ...b }) => (done.has(b.id) || !label ? b : { ...b, label })),
    },
    changed,
    kept,
  };
}

export interface Renames {
  blocks?: Map<string, string>;
  steps?: Map<string, string>;
  signals?: Map<string, string>;
  subsystems?: Map<string, string>;
  buffers?: Map<string, string>;
}

export function renameInCondition(c: Condition, r: Renames): Condition {
  const b = (id: string) => r.blocks?.get(id) ?? id;
  const s = (id: string) => r.steps?.get(id) ?? id;
  if ("all" in c) return { all: c.all.map((x) => renameInCondition(x, r)) };
  if ("any" in c) return { any: c.any.map((x) => renameInCondition(x, r)) };
  if ("not" in c) return { not: renameInCondition(c.not, r) };
  if ("signal" in c) return { signal: r.signals?.get(c.signal) ?? c.signal };
  if ("distance" in c) return { ...c, block: b(c.block), distance: { ...c.distance, to: b(c.distance.to) } };
  if ("block" in c) return { ...c, block: b(c.block) };
  if ("step" in c) return { ...c, step: s(c.step) };
  if ("afterStep" in c) return { ...c, afterStep: s(c.afterStep) };
  const [block, ...rest] = c.after.split(".");
  return { ...c, after: [b(block!), ...rest].join(".") };
}

export function renameInCall(call: ActionCall, r: Renames): ActionCall {
  const re = (text: string) => {
    const [block, action] = text.split(".");
    return `${r.blocks?.get(block!) ?? block}.${action}`;
  };
  if (typeof call === "string") return re(call);
  return { ...call, do: re(call.do), ...(call.startWhen ? { startWhen: renameInCondition(call.startWhen, r) } : {}) };
}

const renameHandoff = (h: Handoff, r: Renames): Handoff =>
  typeof h === "string" ? (r.buffers?.get(h) ?? h) : { ...h, buffer: r.buffers?.get(h.buffer) ?? h.buffer };

/** Renames a block, step, signal, subsystem or buffer everywhere it is used in the project. */
export function renameEverywhere(project: ProjectFile, r: Renames): ProjectFile {
  const cond = (c: Condition | undefined) => (c ? renameInCondition(c, r) : undefined);
  return {
    ...project,
    blocks: project.blocks.map((b) => ({
      ...b,
      id: r.blocks?.get(b.id) ?? b.id,
      interlocks: b.interlocks.map((il) => ({ ...il, requires: renameInCondition(il.requires, r) })),
      ...(b.inWhen ? { inWhen: cond(b.inWhen) } : {}),
      ...(b.resetWhen ? { resetWhen: cond(b.resetWhen) } : {}),
      ...(b.subsystem ? { subsystem: r.subsystems?.get(b.subsystem) ?? b.subsystem } : {}),
    })),
    subsystems: (project.subsystems ?? []).map((sub) => ({
      ...sub,
      id: r.subsystems?.get(sub.id) ?? sub.id,
      ...(sub.cycleCompleteStep ? { cycleCompleteStep: r.steps?.get(sub.cycleCompleteStep) ?? sub.cycleCompleteStep } : {}),
    })),
    buffers: (project.buffers ?? []).map((bf) => ({ ...bf, id: r.buffers?.get(bf.id) ?? bf.id })),
    signals: Object.fromEntries(Object.entries(project.signals).map(([k, v]) => [r.signals?.get(k) ?? k, renameInCondition(v, r)])),
    steps: project.steps.map((s) => ({
      ...s,
      id: r.steps?.get(s.id) ?? s.id,
      ...(s.startWhen ? { startWhen: cond(s.startWhen) } : {}),
      ...(s.completesWhen ? { completesWhen: cond(s.completesWhen) } : {}),
      actions: s.actions.map((a) => renameInCall(a, r)),
      ...(s.subsystem ? { subsystem: r.subsystems?.get(s.subsystem) ?? s.subsystem } : {}),
      ...(s.takesFrom ? { takesFrom: renameHandoff(s.takesFrom, r) } : {}),
      ...(s.putsInto ? { putsInto: renameHandoff(s.putsInto, r) } : {}),
    })),
    rules: project.rules.map((rule) => ({ ...rule, never: renameInCondition(rule.never, r) })),
    ...(project.diagram
      ? {
          diagram: {
            rules: project.diagram.rules,
            signals: Object.fromEntries(Object.entries(project.diagram.signals).map(([k, v]) => [r.signals?.get(k) ?? k, v])),
          },
        }
      : {}),
    simulation: {
      ...project.simulation,
      ...(project.simulation.cycleCompleteStep
        ? { cycleCompleteStep: r.steps?.get(project.simulation.cycleCompleteStep) ?? project.simulation.cycleCompleteStep }
        : {}),
    },
  };
}

// ---------------------------------------------------------------- saving

const SHORT_KEYS = new Set(["min", "typ", "max"]);

/**
 * Writes a project as tidy YAML: ranges, positions, layouts and simple conditions on one line.
 * Note: comments in a hand-edited file are not kept when the editor saves; use the notes fields.
 */
export function projectToYaml(project: ProjectFile): string {
  const clean = JSON.parse(JSON.stringify(project)) as Record<string, any>;
  // leave out empty defaults so the file stays short
  for (const b of clean.blocks ?? []) {
    if (b.positions && !Object.keys(b.positions).length) delete b.positions;
    if (Array.isArray(b.interlocks) && !b.interlocks.length) delete b.interlocks;
    for (const il of b.interlocks ?? []) if (il.onBlocked === "wait") delete il.onBlocked;
    if (b.params && !Object.keys(b.params).length) delete b.params;
  }
  if (clean.signals && !Object.keys(clean.signals).length) delete clean.signals;
  if (Array.isArray(clean.rules) && !clean.rules.length) delete clean.rules;
  if (Array.isArray(clean.subsystems) && !clean.subsystems.length) delete clean.subsystems;
  if (Array.isArray(clean.buffers) && !clean.buffers.length) delete clean.buffers;
  for (const bf of clean.buffers ?? []) if (bf.initial === 0) delete bf.initial;
  for (const st of clean.steps ?? []) if (Array.isArray(st.actions) && !st.actions.length) delete st.actions;

  const doc = parseDocument(stringify(clean, { lineWidth: 0 }));
  const isCollection = (v: unknown) => isMap(v) || isSeq(v);
  visit(doc, {
    Map(_, node, path) {
      const keys = node.items.map((i) => String((i.key as { value?: unknown })?.value ?? ""));
      const parentPair = path[path.length - 1] as { key?: { value?: unknown } } | undefined;
      const parentKey = String(parentPair?.key?.value ?? "");
      const allScalar = node.items.every((i) => !isCollection(i.value));
      const smallNested = node.items.every(
        (i) => !isSeq(i.value) && (!isMap(i.value) || (i.value.items.length <= 3 && i.value.items.every((j) => !isCollection(j.value)))),
      );
      if (keys.length && keys.every((k) => SHORT_KEYS.has(k))) node.flow = true;
      else if (["layout", "positions", "position", "whenTarget", "widths"].includes(parentKey)) node.flow = true;
      else if (allScalar && keys.length === 2 && keys.includes("x") && keys.includes("y")) node.flow = true;
      else if (parentKey === "params" && allScalar && keys.length <= 3) node.flow = true;
      else if (smallNested && keys.some((k) => ["block", "step", "after", "afterStep", "signal", "do"].includes(k))) node.flow = true;
      else if (allScalar && keys.includes("action") && keys.includes("requires")) node.flow = false;
    },
    Seq(_, node, path) {
      const parentPair = path[path.length - 1] as { key?: { value?: unknown } } | undefined;
      const parentKey = String(parentPair?.key?.value ?? "");
      if (parentKey === "actions" && node.items.every((i) => isScalar(i))) node.flow = true;
    },
  });
  const saved = doc.get("savedWith", true);
  if (isScalar(saved)) saved.type = Scalar.QUOTE_DOUBLE;
  return doc.toString({ lineWidth: 0 });
}
