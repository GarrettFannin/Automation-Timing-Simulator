import { type BlockDefinition, blockKey } from "./schema/block.js";
import type { DefaultsFile } from "./schema/config.js";
import { type Condition, forEachLeaf, isPhysical } from "./schema/condition.js";
import type { ActionCall, ProjectFile } from "./schema/project.js";
import { rangeProblem, toRange } from "./schema/time.js";
import type { BlockLibrary } from "./load.js";
import type { Issue } from "./issues.js";
import { resolveParams } from "./params.js";
import { canOpenFile } from "./version.js";

export function callTarget(call: ActionCall): { block: string; action: string; to?: string | number } {
  const text = typeof call === "string" ? call : call.do;
  const [block, action] = text.split(".") as [string, string];
  return { block, action, to: typeof call === "string" ? undefined : call.to };
}

export function definitionFor(library: BlockLibrary, typeAtVersion: string): BlockDefinition | undefined {
  const [type, version] = typeAtVersion.split("@");
  return library.blocks.get(blockKey(type!, Number(version)));
}

/**
 * Checks a project against the installed block library. Validation never changes the file.
 * Unknown block types are reported but kept.
 */
export function validateProject(
  project: ProjectFile,
  library: BlockLibrary,
  config: DefaultsFile | undefined,
  appVersion: string,
): Issue[] {
  const issues: Issue[] = [];
  const add = (severity: Issue["severity"], where: string, message: string) => issues.push({ severity, where, message });

  let open;
  try {
    open = canOpenFile(appVersion, project.savedWith);
  } catch (e) {
    add("error", "savedWith", (e as Error).message);
    return issues;
  }
  if (!open.canOpen) {
    add("error", "savedWith", open.message);
    return issues;
  }

  // ---- blocks
  const defs = new Map<string, BlockDefinition | undefined>();
  project.blocks.forEach((inst, i) => {
    const where = `blocks[${i}] ${inst.id}`;
    if (defs.has(inst.id)) add("error", where, `block id "${inst.id}" is used twice`);
    const def = definitionFor(library, inst.type);
    if (!def) add("error", where, `block type ${inst.type} is not installed; it is kept in the file but cannot be simulated`);
    defs.set(inst.id, def);
    if (!def) return;

    for (const [pid, value] of Object.entries(inst.params)) {
      const p = def.params.find((x) => x.id === pid);
      if (!p) add("error", `${where} > params.${pid}`, `${def.type} has no parameter "${pid}"`);
      else if (p.kind === "bool" && typeof value !== "boolean") add("error", `${where} > params.${pid}`, "must be true or false");
      else if (p.kind !== "bool" && typeof value === "boolean") add("error", `${where} > params.${pid}`, "must be a number");
    }
    for (const r of resolveParams(def, inst, config)) {
      const w = `${where} > params.${r.id}`;
      if (r.value === undefined) {
        add("error", w, "no value. Every block stores all its values; run fill-defaults to add today's company defaults for missing ones");
      } else if (typeof r.value === "object") {
        const problem = rangeProblem(r.value);
        if (problem) add("error", w, problem);
        if (r.kind === "fraction" && r.value.max > 1) add("error", w, "a fraction must be between 0 and 1");
        if (r.kind === "speed" && r.value.min <= 0) add("error", w, "a speed must be above 0");
      }
    }
    if (inst.initialState !== undefined && !def.states.includes(inst.initialState)) {
      add("error", `${where} > initialState`, `"${inst.initialState}" is not a state of ${def.type} (${def.states.join(", ")})`);
    }
    if (!def.axis && (Object.keys(inst.positions).length || inst.startPosition !== undefined)) {
      add("error", where, `${def.type} has no axis, so positions / startPosition do not apply`);
    }
    if (typeof inst.startPosition === "string" && !(inst.startPosition in inst.positions)) {
      add("error", `${where} > startPosition`, `"${inst.startPosition}" is not one of its positions`);
    }
  });

  // ---- steps
  const stepIds = new Set<string>();
  project.steps.forEach((s, i) => {
    if (stepIds.has(s.id)) add("error", `steps[${i}] ${s.id}`, `step id "${s.id}" is used twice`);
    stepIds.add(s.id);
  });
  const blockOf = (id: string) => (defs.has(id) ? { def: defs.get(id) } : undefined);

  const checkCondition = (c: Condition, where: string) => {
    forEachLeaf(c, (leaf) => {
      if ("signal" in leaf) {
        if (!(leaf.signal in project.signals)) add("error", where, `no signal named "${leaf.signal}"`);
      } else if ("block" in leaf) {
        const b = blockOf(leaf.block);
        if (!b) return add("error", where, `no block named "${leaf.block}"`);
        if (!b.def) return;
        if ("position" in leaf || "commanded" in leaf) {
          if (!b.def.axis) add("error", where, `${leaf.block} (${b.def.type}) has no position to test`);
        } else if ("is" in leaf && !b.def.states.includes(leaf.is)) {
          add("error", where, `"${leaf.is}" is not a state of ${leaf.block} (${b.def.states.join(", ")})`);
        }
      } else if ("step" in leaf) {
        if (!stepIds.has(leaf.step)) add("error", where, `no step named "${leaf.step}"`);
      } else if ("afterStep" in leaf) {
        if (!stepIds.has(leaf.afterStep)) add("error", where, `no step named "${leaf.afterStep}"`);
        if (leaf.delay !== undefined) {
          const p = rangeProblem(toRange(leaf.delay));
          if (p) add("error", `${where} > delay`, p);
        }
      } else if ("after" in leaf) {
        const [blockId, actionId, moment] = leaf.after.split(".") as [string, string, string];
        const b = blockOf(blockId);
        if (!b) return add("error", where, `no block named "${blockId}"`);
        if (leaf.delay !== undefined) {
          const p = rangeProblem(toRange(leaf.delay));
          if (p) add("error", `${where} > delay`, p);
        }
        if (!b.def) return;
        const action = b.def.actions.find((a) => a.id === actionId);
        if (!action) return add("error", where, `${blockId} (${b.def.type}) has no action "${actionId}"`);
        const moments = ["started", "done", ...action.events.map((e) => e.id)];
        if (!moments.includes(moment)) add("error", where, `${blockId}.${actionId} has no moment "${moment}" (${moments.join(", ")})`);
      }
    });
  };

  const PHYSICAL_ONLY = "can only test device states, positions and signals (not steps or moments), because it describes the machine itself";

  // ---- signals
  for (const [name, c] of Object.entries(project.signals)) {
    checkCondition(c, `signals.${name}`);
    if (!isPhysical(c)) add("error", `signals.${name}`, `a signal ${PHYSICAL_ONLY}`);
  }
  const visiting = new Set<string>();
  const finished = new Set<string>();
  const findLoop = (name: string, path: string[]): string[] | undefined => {
    if (finished.has(name) || !(name in project.signals)) return undefined;
    if (visiting.has(name)) return [...path, name];
    visiting.add(name);
    let loop: string[] | undefined;
    forEachLeaf(project.signals[name]!, (leaf) => {
      if (!loop && "signal" in leaf) loop = findLoop(leaf.signal, [...path, name]);
    });
    visiting.delete(name);
    finished.add(name);
    return loop;
  };
  for (const name of Object.keys(project.signals)) {
    const loop = findLoop(name, []);
    if (loop) {
      add("error", `signals.${name}`, `signals refer to each other in a loop: ${loop.join(" -> ")}`);
      break;
    }
  }

  // ---- interlocks
  project.blocks.forEach((inst, bi) => {
    const def = defs.get(inst.id);
    inst.interlocks.forEach((il, ii) => {
      const w = `blocks[${bi}] ${inst.id} > interlocks[${ii}]`;
      checkCondition(il.requires, `${w} > requires`);
      if (!isPhysical(il.requires)) add("error", w, `an interlock ${PHYSICAL_ONLY}`);
      if (!def) return;
      const action = def.actions.find((a) => a.id === il.action);
      if (!action) add("error", w, `${def.type} has no action "${il.action}" (${def.actions.map((a) => a.id).join(", ")})`);
      else if (il.whenTarget && !action.needsTarget) add("error", `${w} > whenTarget`, `whenTarget only applies to axis moves; ${il.action} is not one`);
      if (def?.axis && mentionsOwnCommanded(il.requires, inst.id, project.signals)) {
        add(
          "warning",
          w,
          `this interlock on ${inst.id}.${il.action} tests ${inst.id}'s own commanded position, which is the target of the move before ` +
            `(it only changes when this move starts). To hold only moves going above or below a line, use "when its target is above / below".`,
        );
      }
    });
  });

  // ---- rules
  project.rules.forEach((rule, ri) => {
    const w = `rules[${ri}] ${rule.name}`;
    checkCondition(rule.never, `${w} > never`);
    if (!isPhysical(rule.never)) add("error", w, `a rule ${PHYSICAL_ONLY}`);
  });

  project.steps.forEach((step, si) => {
    const where = `steps[${si}] ${step.id}`;
    if (step.startWhen) checkCondition(step.startWhen, `${where} > startWhen`);
    if (step.completesWhen) checkCondition(step.completesWhen, `${where} > completesWhen`);
    if (!step.actions.length && !step.completesWhen) {
      add("warning", where, "has no actions and no completesWhen, so it completes as soon as it starts");
    }
    step.actions.forEach((call, ci) => {
      const w = `${where} > actions[${ci}]`;
      const { block, action, to } = callTarget(call);
      const b = blockOf(block);
      if (!b) return add("error", w, `no block named "${block}"`);
      if (typeof call !== "string" && call.startWhen) checkCondition(call.startWhen, `${w} > startWhen`);
      if (!b.def) return;
      const a = b.def.actions.find((x) => x.id === action);
      if (!a) return add("error", w, `${block} (${b.def.type}) has no action "${action}" (${b.def.actions.map((x) => x.id).join(", ")})`);
      if (a.needsTarget && to === undefined) add("error", w, `${block}.${action} needs a target: write it as { do: ${block}.${action}, to: <position> }`);
      if (!a.needsTarget && to !== undefined) add("error", w, `${block}.${action} does not take a target`);
      if (typeof to === "string") {
        const inst = project.blocks.find((x) => x.id === block)!;
        if (!(to in inst.positions)) add("error", w, `"${to}" is not a named position of ${block}`);
      }
    });
  });

  for (const key of ["scanTime", "inputDelay", "outputDelay"] as const) {
    if (project.plc[key] === undefined) {
      add("warning", `plc.${key}`, "not set, so counted as 0 ms. Run fill-defaults to add the company value");
    } else {
      const p = rangeProblem(toRange(project.plc[key]!));
      if (p) add("error", `plc.${key}`, p);
    }
  }

  if (project.simulation.cycleCompleteStep && !stepIds.has(project.simulation.cycleCompleteStep)) {
    add("error", "simulation.cycleCompleteStep", `no step named "${project.simulation.cycleCompleteStep}"`);
  }
  const loadedPerCycle = project.steps.reduce((n, s) => n + (s.partLoaded === undefined ? 0 : s.partLoaded === true ? 1 : s.partLoaded), 0);
  const completedPerCycle = project.steps.reduce((n, s) => n + (s.partComplete === undefined ? 0 : s.partComplete === true ? 1 : s.partComplete), 0) || 1;
  if (loadedPerCycle && loadedPerCycle !== completedPerCycle) {
    add(
      "warning",
      "steps",
      `each cycle loads ${loadedPerCycle} part${loadedPerCycle === 1 ? "" : "s"} but completes ${completedPerCycle}: check the Part loaded and Part complete counts (production times pair parts first in, first out)`,
    );
  }
  if (!project.steps.some((s) => s.partComplete !== undefined)) {
    add("warning", "steps", `no step is marked Part complete, so the last step counts as one part. Tick "Part complete" on the step (or steps) that finish a part`);
  }
  if (open.fileIsNewerRevision) {
    add("warning", "savedWith", `saved with newer revision v${project.savedWith}; it opens because only the revision differs`);
  }
  return issues;
}

function mentionsOwnCommanded(c: Condition, block: string, signals: Record<string, Condition>, seen = new Set<string>()): boolean {
  let found = false;
  forEachLeaf(c, (leaf) => {
    if ("commanded" in leaf && leaf.block === block) found = true;
    else if ("signal" in leaf && !seen.has(leaf.signal) && signals[leaf.signal]) {
      seen.add(leaf.signal);
      if (mentionsOwnCommanded(signals[leaf.signal]!, block, signals, seen)) found = true;
    }
  });
  return found;
}
