import { z } from "zod";
import { type Condition, forEachLeaf } from "../schema/condition.js";
import { BlockInstance, type ProjectFile, Step } from "../schema/project.js";
import { renameEverywhere, uniqueId } from "./model.js";
import { callTarget } from "../validateProject.js";

/**
 * Station templates: a group of steps with the blocks they use, the signals and rules about those blocks,
 * saved to a file and inserted into another machine. Inserting renames anything that would clash.
 */

export const TemplateFile = z.strictObject({
  format: z.literal("ats-template"),
  formatVersion: z.literal(1),
  savedWith: z.string(),
  name: z.string(),
  description: z.string().optional(),
  blocks: z.array(BlockInstance),
  signals: z.record(z.string(), z.any()).default({}),
  steps: z.array(Step),
  rules: z.array(z.strictObject({ name: z.string(), never: z.any(), notes: z.string().optional() })).default([]),
});
export type TemplateFile = z.infer<typeof TemplateFile>;

const signalsIn = (c: Condition | undefined, out = new Set<string>()) => {
  if (c) forEachLeaf(c, (l) => "signal" in l && out.add(l.signal));
  return out;
};
const blocksIn = (c: Condition | undefined, out = new Set<string>()) => {
  if (c)
    forEachLeaf(c, (l) => {
      if ("block" in l) out.add(l.block);
      if ("distance" in l) out.add(l.distance.to);
      if ("after" in l) out.add(l.after.split(".")[0]!);
    });
  return out;
};

/** Makes a template from some steps of a project. */
export function extractTemplate(project: ProjectFile, stepIds: string[], name: string, appVersion: string): TemplateFile {
  const steps = project.steps.filter((s) => stepIds.includes(s.id));
  const blockIds = new Set<string>();
  for (const s of steps) for (const a of s.actions) blockIds.add(callTarget(a).block);
  const blocks = project.blocks.filter((b) => blockIds.has(b.id));
  // signals used by these steps or by the blocks' interlocks, and the signals those use
  const sigs = new Set<string>();
  for (const s of steps) {
    signalsIn(s.startWhen, sigs);
    signalsIn(s.completesWhen, sigs);
  }
  for (const b of blocks) for (const il of b.interlocks) signalsIn(il.requires, sigs);
  let grew = true;
  while (grew) {
    grew = false;
    for (const name of [...sigs]) {
      for (const inner of signalsIn(project.signals[name])) {
        if (!sigs.has(inner)) {
          sigs.add(inner);
          grew = true;
        }
      }
    }
  }
  const signals = Object.fromEntries([...sigs].filter((s) => s in project.signals).map((s) => [s, project.signals[s]!]));
  // rules whose blocks (through signals too) are all in the template
  const ruleBlocks = (c: Condition) => {
    const out = blocksIn(c);
    for (const s of signalsIn(c)) blocksIn(project.signals[s], out);
    return out;
  };
  const rules = project.rules.filter((r) => [...ruleBlocks(r.never)].every((b) => blockIds.has(b)));
  for (const r of rules) for (const s of signalsIn(r.never)) if (s in project.signals) signals[s] = project.signals[s]!;
  return TemplateFile.parse({ format: "ats-template", formatVersion: 1, savedWith: appVersion, name, blocks, signals, steps, rules });
}

/**
 * Adds a template to a project. Blocks, steps and signals whose names are taken get new names
 * (Clamp -> Clamp_2), changed everywhere they are used in the inserted part.
 * Returns the new project and the names that changed.
 */
export function insertTemplate(
  project: ProjectFile,
  template: TemplateFile,
  offset = { x: 0, y: 0 },
): { project: ProjectFile; renamed: string[] } {
  const blockMap = new Map<string, string>();
  const stepMap = new Map<string, string>();
  const signalMap = new Map<string, string>();
  const takenBlocks = project.blocks.map((b) => b.id);
  const takenSteps = project.steps.map((s) => s.id);
  const takenSignals = Object.keys(project.signals);
  for (const b of template.blocks) {
    const id = uniqueId(b.id, takenBlocks);
    takenBlocks.push(id);
    if (id !== b.id) blockMap.set(b.id, id);
  }
  for (const s of template.steps) {
    const id = uniqueId(s.id, takenSteps);
    takenSteps.push(id);
    if (id !== s.id) stepMap.set(s.id, id);
  }
  for (const name of Object.keys(template.signals)) {
    const id = uniqueId(name, takenSignals);
    takenSignals.push(id);
    if (id !== name) signalMap.set(name, id);
  }
  const part: ProjectFile = {
    ...project,
    blocks: template.blocks,
    signals: template.signals as ProjectFile["signals"],
    steps: template.steps,
    rules: template.rules as ProjectFile["rules"],
    simulation: { parts: 12, nextCycleStarts: "free" },
  };
  const renamed = renameEverywhere(part, { blocks: blockMap, steps: stepMap, signals: signalMap });
  const shift = <T extends { layout?: { x: number; y: number } }>(x: T): T =>
    x.layout ? { ...x, layout: { x: x.layout.x + offset.x, y: x.layout.y + offset.y } } : x;
  return {
    project: {
      ...project,
      blocks: [...project.blocks, ...renamed.blocks.map(shift)],
      signals: { ...project.signals, ...renamed.signals },
      steps: [...project.steps, ...renamed.steps.map(shift)],
      rules: [...project.rules, ...renamed.rules],
    },
    renamed: [...blockMap, ...stepMap, ...signalMap].map(([a, b]) => `${a} -> ${b}`),
  };
}
