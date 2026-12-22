import type { BlockInstance, ProjectFile, Step } from "../schema/project.js";
import { callTarget } from "../validateProject.js";
import { deviceOwners as deviceOwnersOf } from "../engine/cycle.js";
import { renameEverywhere, uniqueId } from "./model.js";

/**
 * Copy, cut and paste of steps and devices, and deleting a subsystem.
 *
 * Cut removes at once and paste puts back under the same ids, so everything that refers to them still works:
 * that is how steps and devices move to another subsystem. Copy pastes new copies with new ids; references
 * between the copied items follow the new ids, references to anything else stay as they were.
 */
export type Clip =
  { kind: "steps"; items: Step[]; cut: boolean; from?: string } | { kind: "blocks"; items: BlockInstance[]; cut: boolean; from?: string };

const clone = <T>(x: T): T => structuredClone(x);

/** A copy's id: Clamp -> Clamp_2, Clamp_2 -> Clamp_3. */
const copyId = (id: string, taken: Iterable<string>) => uniqueId(id.replace(/_\d+$/, ""), taken);

export function copySteps(project: ProjectFile, ids: string[]): Clip {
  return { kind: "steps", items: project.steps.filter((s) => ids.includes(s.id)).map(clone), cut: false };
}

export function copyBlocks(project: ProjectFile, ids: string[]): Clip {
  return { kind: "blocks", items: project.blocks.filter((b) => ids.includes(b.id)).map(clone), cut: false };
}

/** Removes the steps and returns them on the clipboard. Refuses (undefined) if no step would be left. */
export function cutSteps(project: ProjectFile, ids: string[]): { project: ProjectFile; clip: Clip } | undefined {
  const clip = copySteps(project, ids);
  if (!clip.items.length || clip.items.length >= project.steps.length) return undefined;
  return { project: { ...project, steps: project.steps.filter((s) => !ids.includes(s.id)) }, clip: { ...clip, cut: true } };
}

export function cutBlocks(project: ProjectFile, ids: string[]): { project: ProjectFile; clip: Clip } | undefined {
  const clip = copyBlocks(project, ids);
  if (!clip.items.length) return undefined;
  return { project: { ...project, blocks: project.blocks.filter((b) => !ids.includes(b.id)) }, clip: { ...clip, cut: true } };
}

export interface PasteResult {
  project: ProjectFile;
  /** Ids of what was pasted, as pasted. */
  ids: string[];
  /** "old -> new" for every id that changed. */
  renamed: string[];
  /** Devices whose owning subsystem changed to the paste target. */
  movedDevices: string[];
}

/**
 * Pastes the clipboard. subsystem: the subsystem to paste into (machines with subsystems); steps go after its last
 * step, devices are given to it. Without one, steps keep the subsystem they had and devices keep theirs.
 */
export function paste(project: ProjectFile, clip: Clip, subsystem: string | undefined): PasteResult {
  const subs = project.subsystems ?? [];
  const target = subs.some((x) => x.id === subsystem) ? subsystem : undefined;
  const stepMap = new Map<string, string>();
  const blockMap = new Map<string, string>();
  const steps: Step[] = [];
  const blocks: BlockInstance[] = [];
  if (clip.kind === "steps") {
    const taken = project.steps.map((s) => s.id);
    for (const s of clip.items) {
      // a cut keeps its id; a copy (or a cut pasted twice) gets a new one
      const id = clip.cut && !taken.includes(s.id) ? s.id : copyId(s.id, taken);
      taken.push(id);
      if (id !== s.id) stepMap.set(s.id, id);
      steps.push(clone(s));
    }
  } else {
    const taken = project.blocks.map((b) => b.id);
    for (const b of clip.items) {
      const id = clip.cut && !taken.includes(b.id) ? b.id : copyId(b.id, taken);
      taken.push(id);
      if (id !== b.id) blockMap.set(b.id, id);
      blocks.push(clone(b));
    }
  }
  // references among the pasted items follow their new ids
  const part = renameEverywhere(
    {
      ...project,
      steps,
      blocks,
      signals: {},
      rules: [],
      subsystems: [],
      buffers: [],
      diagram: undefined,
      simulation: { ...project.simulation, cycleCompleteStep: undefined },
    },
    { steps: stepMap, blocks: blockMap },
  );
  let out: ProjectFile = { ...project };
  const movedDevices: string[] = [];
  if (clip.kind === "steps") {
    const pasted = part.steps.map((s) => {
      const x: Step = { ...s };
      if (target) x.subsystem = target;
      else if (!subs.length) delete x.subsystem;
      else if (!subs.some((q) => q.id === x.subsystem)) x.subsystem = subs[0]!.id;
      return x;
    });
    // place them below the steps already in the subsystem they go to, keeping their own arrangement
    const dest = pasted[0]?.subsystem;
    const peers = project.steps.filter((s) => s.subsystem === dest);
    const bottom = peers.reduce((m, s, i) => Math.max(m, (s.layout?.y ?? 30 + i * 130) + 130), 30);
    const top = Math.min(...pasted.map((s, i) => s.layout?.y ?? 30 + i * 130));
    pasted.forEach((s, i) => (s.layout = { x: s.layout?.x ?? 40, y: (s.layout?.y ?? 30 + i * 130) - top + bottom }));
    // insert after the last step of that subsystem (list order is step order)
    const lastIndex = project.steps.reduce((m, s, i) => (s.subsystem === dest ? i : m), project.steps.length - 1);
    const list = [...project.steps];
    list.splice(lastIndex + 1, 0, ...pasted);
    out.steps = list;
    // devices these steps command go with them, unless another subsystem's steps still command them
    if (target) {
      const commanded = new Set(pasted.flatMap((s) => s.actions.map((a) => callTarget(a).block)));
      out.blocks = project.blocks.map((b) => {
        if (!commanded.has(b.id) || !b.subsystem || b.subsystem === target) return b;
        const others = project.steps.some((s) => s.subsystem !== target && s.actions.some((a) => callTarget(a).block === b.id));
        if (others) return b;
        movedDevices.push(b.id);
        return { ...b, subsystem: target };
      });
    }
  } else {
    const pasted = part.blocks.map((b) => {
      const x: BlockInstance = { ...b };
      if (target) {
        if (x.subsystem !== target) movedDevices.push(x.id);
        x.subsystem = target;
      } else if (!subs.length || !subs.some((q) => q.id === x.subsystem)) delete x.subsystem;
      // copies sit next to the originals
      if (!clip.cut && x.layout) x.layout = { x: x.layout.x + 40, y: x.layout.y + 40 };
      return x;
    });
    out.blocks = [...project.blocks, ...pasted];
  }
  out = { ...out };
  return {
    project: out,
    ids: clip.kind === "steps" ? part.steps.map((s) => s.id) : part.blocks.map((b) => b.id),
    renamed: [...stepMap, ...blockMap].map(([a, b]) => `${a} -> ${b}`),
    movedDevices,
  };
}

/**
 * Deletes a subsystem. Its steps move to another subsystem (moveTo), or are deleted with it. Deleting the last
 * subsystem turns the machine back into one sequence and keeps its steps. Devices it owned lose that setting
 * (or follow the steps when they move). Returns undefined with a reason when it cannot.
 */
export function deleteSubsystem(
  project: ProjectFile,
  id: string,
  how: { moveTo: string } | { deleteSteps: true } | { oneSequence: true },
): { project: ProjectFile } | { refused: string } {
  const sub = project.subsystems.find((x) => x.id === id);
  if (!sub) return { refused: `There is no subsystem "${id}".` };
  const own = project.steps.filter((s) => s.subsystem === id);
  const rest = project.subsystems.filter((x) => x.id !== id);
  if ("oneSequence" in how) {
    if (rest.length) return { refused: "Only the last subsystem can be turned back into one sequence." };
    return {
      project: {
        ...project,
        subsystems: [],
        steps: project.steps.map(({ subsystem: _s, ...s }) => s),
        blocks: project.blocks.map(({ subsystem: _s, ...b }) => b),
        simulation: {
          ...project.simulation,
          ...(sub.nextCycleStarts ? { nextCycleStarts: sub.nextCycleStarts } : {}),
          ...(sub.cycleCompleteStep ? { cycleCompleteStep: sub.cycleCompleteStep } : {}),
        },
      },
    };
  }
  if ("moveTo" in how) {
    if (!rest.some((x) => x.id === how.moveTo)) return { refused: `There is no other subsystem "${how.moveTo}" to move the steps to.` };
    // the moved steps go after the target's own steps, in the same order
    const kept = project.steps.filter((s) => s.subsystem !== id);
    const moved = own.map((s) => ({ ...s, subsystem: how.moveTo }));
    const lastIndex = kept.reduce((m, s, i) => (s.subsystem === how.moveTo ? i : m), kept.length - 1);
    kept.splice(lastIndex + 1, 0, ...moved);
    return {
      project: {
        ...project,
        subsystems: rest,
        steps: kept,
        blocks: project.blocks.map((b) => (b.subsystem === id ? { ...b, subsystem: how.moveTo } : b)),
      },
    };
  }
  if (own.length >= project.steps.length)
    return { refused: "A machine needs at least one step: move the steps to another subsystem instead." };
  if (!rest.length) return { refused: "This is the last subsystem: turn it back into one sequence instead." };
  return {
    project: {
      ...project,
      subsystems: rest,
      steps: project.steps.filter((s) => s.subsystem !== id),
      blocks: project.blocks.map(({ subsystem, ...b }) => (subsystem === id || subsystem === undefined ? b : { ...b, subsystem })),
    },
  };
}

export interface MirrorResult {
  project: ProjectFile;
  /** The new subsystem's id. */
  subsystem: string;
  /** "old -> new" for every copied or re-pointed id. */
  renamed: string[];
}

/**
 * Mirrors a subsystem: a copy of its steps, its own devices and the buffers it uses, with `find` replaced by
 * `replace` in every id, name and label (LH -> RH). A reference to something outside it follows the
 * replacement too when that exists (a condition on Fixture_LH becomes Fixture_RH if there is one); otherwise it
 * stays as it was (both sides wait for the same rail handler step). Shared devices are not copied: the copy
 * commands the mirrored one if it exists, else the same one.
 */
export function mirrorSubsystem(project: ProjectFile, subId: string, find: string, replace: string): MirrorResult | undefined {
  const sub = project.subsystems.find((x) => x.id === subId);
  if (!sub || !find) return undefined;
  const rep = (t: string) => t.split(find).join(replace);
  const owners = deviceOwnersOf(project);
  const steps = project.steps.filter((s) => s.subsystem === subId);
  const blocks = project.blocks.filter((b) => owners.get(b.id) === subId && !b.shared);
  const stepIds = new Set(steps.map((s) => s.id));
  const blockIds = new Set(blocks.map((b) => b.id));
  const takenSteps = project.steps.map((s) => s.id);
  const takenBlocks = project.blocks.map((b) => b.id);
  const takenSubs = project.subsystems.map((s) => s.id);
  const newSub = rep(subId) !== subId && !takenSubs.includes(rep(subId)) ? rep(subId) : uniqueId(`${subId}_2`, takenSubs);
  const fresh = (id: string, taken: string[]) => {
    const r = rep(id);
    const out = r !== id && !taken.includes(r) ? r : copyId(id, taken);
    taken.push(out);
    return out;
  };
  const stepMap = new Map<string, string>();
  const blockMap = new Map<string, string>();
  const bufferMap = new Map<string, string>();
  for (const s of steps) stepMap.set(s.id, fresh(s.id, takenSteps));
  for (const b of blocks) blockMap.set(b.id, fresh(b.id, takenBlocks));
  // references outside the subsystem follow the replacement when the mirrored item exists
  for (const s of project.steps)
    if (!stepIds.has(s.id) && rep(s.id) !== s.id && takenSteps.includes(rep(s.id))) stepMap.set(s.id, rep(s.id));
  for (const b of project.blocks)
    if (!blockIds.has(b.id) && rep(b.id) !== b.id && project.blocks.some((x) => x.id === rep(b.id))) blockMap.set(b.id, rep(b.id));
  // buffers this subsystem uses: mirrored (made if missing) when the replacement changes their id
  const newBuffers: ProjectFile["buffers"] = [];
  const used = new Set(
    steps.flatMap((s) => [s.putsInto, s.takesFrom].filter((x): x is string => !!x).map((h) => h.split(/[^A-Za-z0-9_]/)[0]!)),
  );
  for (const id of used) {
    const r = rep(id);
    if (r === id) continue;
    bufferMap.set(id, r);
    const orig = project.buffers.find((b) => b.id === id);
    if (orig && !project.buffers.some((b) => b.id === r))
      newBuffers.push({ ...clone(orig), id: r, ...(orig.name ? { name: rep(orig.name) } : {}) });
  }
  const mini = renameEverywhere(
    {
      ...project,
      steps: steps.map(clone),
      blocks: blocks.map(clone),
      signals: {},
      rules: [],
      subsystems: [],
      buffers: [],
      diagram: undefined,
      simulation: { ...project.simulation, cycleCompleteStep: undefined },
    },
    { steps: stepMap, blocks: blockMap, buffers: bufferMap },
  );
  const text = <T extends { name?: string; label?: string }>(x: T): T => ({
    ...x,
    ...(x.name ? { name: rep(x.name) } : {}),
    ...(x.label ? { label: rep(x.label) } : {}),
  });
  const newSteps = mini.steps.map((s) => ({
    ...text(s),
    subsystem: newSub,
    actions: s.actions.map((a) => (typeof a === "string" ? a : text(a))),
  }));
  const newBlocks = mini.blocks.map((b) => ({
    ...text(b),
    subsystem: newSub,
    ...(b.layout ? { layout: { x: b.layout.x + 40, y: b.layout.y + 40 } } : {}),
  }));
  const subs = [...project.subsystems];
  subs.splice(subs.indexOf(sub) + 1, 0, {
    ...clone(sub),
    id: newSub,
    ...(sub.name ? { name: rep(sub.name) } : {}),
    ...(sub.cycleCompleteStep ? { cycleCompleteStep: stepMap.get(sub.cycleCompleteStep) ?? sub.cycleCompleteStep } : {}),
  });
  return {
    project: {
      ...project,
      subsystems: subs,
      steps: [...project.steps, ...newSteps],
      blocks: [...project.blocks, ...newBlocks],
      buffers: [...project.buffers, ...newBuffers],
    },
    subsystem: newSub,
    renamed: [[subId, newSub] as const, ...stepMap, ...blockMap, ...bufferMap].map(([a, b]) => `${a} -> ${b}`),
  };
}
