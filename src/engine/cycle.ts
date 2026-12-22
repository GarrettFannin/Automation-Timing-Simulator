import type { Condition } from "../schema/condition.js";
import { type ProjectFile, handoff } from "../schema/project.js";

/**
 * How a machine's cycles are set up: which steps finish parts, which step completes a cycle,
 * when the next cycle may start, and how many cycles to run.
 *
 * A machine is one sequence of steps, or several subsystems that each run their own sequence at the same
 * time. A cycle is one pass through a sequence. The machine's cycle is the cycle of the sequence that
 * finishes parts (its "final" sequence).
 */
export interface SequenceInfo {
  /** Subsystem id ("" for a machine without subsystems). */
  id: string;
  name: string;
  /** Global step indices of this sequence, in list order. */
  indices: number[];
  cycleCompleteStep: string;
  nextCycleStarts: "afterCycle" | "free";
  /** Parts this sequence handles per cycle: its part-complete steps, or what it puts into / takes from buffers. 1 if none. */
  partsPerCycle: number;
  /** Cycles this sequence runs to make the parts asked for (at least 2). */
  cyclesToRun: number;
  /**
   * Global indices of its entry steps: the steps that do not wait for another step of the same cycle (they hang off
   * Start). With nextCycleStarts afterCycle they wait for the previous cycle to be complete.
   */
  entries: number[];
}

export interface CycleInfo {
  /** Steps that finish parts, with how many each finishes, in list order (the last step if none is marked). */
  partSteps: { id: string; index: number; count: number }[];
  /** Parts per machine cycle (one cycle of the final sequence). */
  partsPerCycle: number;
  /** Steps where workpieces enter, with how many (the first step, with parts per cycle, if none is marked). */
  loadSteps: { id: string; index: number; count: number }[];
  partsLoadedPerCycle: number;
  /** The final sequence's cycle-complete step and start setting. */
  cycleCompleteStep: string;
  nextCycleStarts: "afterCycle" | "free";
  /** Machine cycles the simulation runs (cycles of the final sequence). */
  cyclesToRun: number;
  /** Parts the run is asked to make ("time to make all parts" is measured to the last of these). */
  partsWanted: number;
  sequences: SequenceInfo[];
  /** Index in sequences of the final sequence. */
  final: number;
  /** For each global step index: its sequence (index in sequences) and the step above it in that sequence. */
  seqOfStep: number[];
  prevInSeq: (number | undefined)[];
}

const count = (v: true | number | undefined) => (v === undefined ? 0 : v === true ? 1 : v);

export function cycleInfo(project: ProjectFile): CycleInfo {
  const steps = project.steps;
  const sim = project.simulation;
  const subs = project.subsystems ?? [];

  // ---- sequences
  const groups: { id: string; name: string; indices: number[]; nextCycleStarts?: "afterCycle" | "free"; cycleCompleteStep?: string }[] =
    subs.length
      ? subs.map((s) => ({
          id: s.id,
          name: s.name ?? s.id,
          indices: steps.flatMap((st, i) => (st.subsystem === s.id ? [i] : [])),
          nextCycleStarts: s.nextCycleStarts,
          cycleCompleteStep: s.cycleCompleteStep,
        }))
      : [{ id: "", name: project.name, indices: steps.map((_, i) => i), cycleCompleteStep: sim.cycleCompleteStep }];
  // steps whose subsystem is missing or unknown still run, in a sequence of their own (validation reports them)
  const placed = new Set(groups.flatMap((g) => g.indices));
  const loose = steps.flatMap((_, i) => (placed.has(i) ? [] : [i]));
  if (loose.length) groups.push({ id: "", name: "(no subsystem)", indices: loose });
  const used = groups.filter((g) => g.indices.length);

  let partSteps = steps.flatMap((s, index) => (s.partComplete === undefined ? [] : [{ id: s.id, index, count: count(s.partComplete) }]));
  // the final sequence: the one with the first part-complete step, else the last sequence
  let final = partSteps.length ? used.findIndex((g) => g.indices.includes(partSteps[0]!.index)) : used.length - 1;
  if (final < 0) final = used.length - 1;
  const finalGroup = used[final]!;
  // none marked: the final sequence's last step finishes one part (as in files before 00.10.00)
  if (!partSteps.length) {
    const last = finalGroup.indices[finalGroup.indices.length - 1]!;
    partSteps = [{ id: steps[last]!.id, index: last, count: 1 }];
  }
  const partsPerCycle = partSteps.filter((p) => finalGroup.indices.includes(p.index)).reduce((n, s) => n + s.count, 0);
  let loadSteps = steps.flatMap((s, index) => (s.partLoaded === undefined ? [] : [{ id: s.id, index, count: count(s.partLoaded) }]));
  // none marked: every part of the cycle enters at the first step
  if (!loadSteps.length) {
    const first = used[0]!.indices[0]!;
    loadSteps = [{ id: steps[first]!.id, index: first, count: partsPerCycle }];
  }
  const partsLoadedPerCycle = loadSteps.reduce((n, s) => n + s.count, 0);

  const perCycle = Math.max(1, partsPerCycle);
  const machineCycles = sim.cycles ?? Math.ceil((sim.parts ?? 12) / perCycle);
  const partsWanted = sim.cycles !== undefined ? sim.cycles * partsPerCycle : (sim.parts ?? 12);

  const sequences: SequenceInfo[] = used.map((g, k) => {
    const sum = (f: (i: number) => number) => g.indices.reduce((n, i) => n + f(i), 0);
    const ppc =
      k === final
        ? perCycle
        : sum((i) => count(steps[i]!.partComplete)) ||
          sum((i) => (steps[i]!.putsInto ? handoff(steps[i]!.putsInto!).count : 0)) ||
          sum((i) => (steps[i]!.takesFrom ? handoff(steps[i]!.takesFrom!).count : 0)) ||
          sum((i) => count(steps[i]!.partLoaded)) ||
          1;
    return {
      id: g.id,
      name: g.name,
      indices: g.indices,
      entries: g.indices.filter((i, j) => isEntry(steps, i, j > 0, new Set(g.indices.map((x) => steps[x]!.id)))),
      cycleCompleteStep: g.cycleCompleteStep ?? steps[g.indices[g.indices.length - 1]!]!.id,
      nextCycleStarts: g.nextCycleStarts ?? sim.nextCycleStarts,
      partsPerCycle: ppc,
      cyclesToRun: k === final ? Math.max(2, machineCycles) : Math.max(2, Math.ceil(partsWanted / ppc)),
    };
  });
  const seqOfStep: number[] = [];
  const prevInSeq: (number | undefined)[] = [];
  sequences.forEach((sq, k) =>
    sq.indices.forEach((i, j) => {
      seqOfStep[i] = k;
      prevInSeq[i] = j > 0 ? sq.indices[j - 1] : undefined;
    }),
  );
  const fs = sequences[final]!;
  return {
    partSteps,
    partsPerCycle,
    loadSteps,
    partsLoadedPerCycle,
    cycleCompleteStep: fs.cycleCompleteStep,
    nextCycleStarts: fs.nextCycleStarts,
    cyclesToRun: fs.cyclesToRun,
    partsWanted,
    sequences,
    final,
    seqOfStep,
    prevInSeq,
  };
}

/**
 * True if a step does not wait for any other step of its own sequence in the same cycle: its start condition names no
 * such step (directly, or through a moment of an action another step commands), and it has one (no condition after
 * the first step means "after the step above").
 */
function isEntry(steps: ProjectFile["steps"], index: number, hasAbove: boolean, seqIds: Set<string>): boolean {
  const st = steps[index]!;
  if (!st.startWhen) return !hasAbove;
  let entry = true;
  const visit = (c: Condition) => {
    if ("all" in c) return c.all.forEach(visit);
    if ("any" in c) return c.any.forEach(visit);
    if ("not" in c) return visit(c.not);
    if ("part" in c && c.part === "previous") return;
    if ("step" in c && seqIds.has(c.step) && c.step !== st.id) entry = false;
    else if ("afterStep" in c && seqIds.has(c.afterStep) && c.afterStep !== st.id) entry = false;
    else if ("after" in c) {
      const [block, action] = c.after.split(".");
      const call = `${block}.${action}`;
      if (steps.some((x) => x !== st && seqIds.has(x.id) && x.actions.some((a) => (typeof a === "string" ? a : a.do) === call)))
        entry = false;
    }
  };
  visit(st.startWhen);
  return entry;
}

/**
 * Cycles each sequence runs when the machine runs `machineCycles` cycles (the final sequence's), so the
 * other sequences make or take the same number of parts.
 */
export function sequenceCycles(info: CycleInfo, machineCycles?: number): number[] {
  if (machineCycles === undefined) return info.sequences.map((s) => s.cyclesToRun);
  const parts = machineCycles * Math.max(1, info.partsPerCycle);
  return info.sequences.map((s, k) => (k === info.final ? machineCycles : Math.max(2, Math.ceil(parts / s.partsPerCycle))));
}

/**
 * The start condition the simulation and the checks use for a step: its own startWhen, or "the step above (in its
 * sequence) is done"; for an entry step (one that waits for no other step of the same cycle) with nextCycleStarts
 * afterCycle, also "the cycle-complete step is done for the previous cycle". The list order means nothing else.
 */
export function effectiveStart(project: ProjectFile, index: number, info: CycleInfo = cycleInfo(project)): Condition | undefined {
  const steps = project.steps;
  const prev = info.prevInSeq[index];
  const own = steps[index]!.startWhen ?? (prev !== undefined ? { step: steps[prev]!.id, is: "done" as const } : undefined);
  const seq = info.sequences[info.seqOfStep[index]!]!;
  if (!seq.entries.includes(index) || seq.nextCycleStarts !== "afterCycle") return own;
  const gate: Condition = { step: seq.cycleCompleteStep, is: "done", part: "previous" };
  if (!own) return gate;
  return "all" in own ? { all: [...own.all, gate] } : { all: [own, gate] };
}

/** Which subsystem owns each device: its subsystem setting, else the subsystem whose steps command it. */
export function deviceOwners(project: ProjectFile): Map<string, string> {
  const out = new Map<string, string>();
  for (const b of project.blocks) if (b.subsystem) out.set(b.id, b.subsystem);
  for (const st of project.steps) {
    if (!st.subsystem) continue;
    for (const c of st.actions) {
      const block = typeof c === "string" ? c.split(".")[0]! : c.do.split(".")[0]!;
      if (!out.has(block)) out.set(block, st.subsystem);
    }
  }
  return out;
}

/**
 * Every subsystem a device is commanded from (a shared device can have several), plus its own `subsystem`.
 */
export function deviceUsers(project: ProjectFile): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  const add = (b: string, s: string) => out.set(b, (out.get(b) ?? new Set()).add(s));
  for (const b of project.blocks) if (b.subsystem) add(b.id, b.subsystem);
  for (const st of project.steps) {
    if (!st.subsystem) continue;
    for (const c of st.actions) add(typeof c === "string" ? c.split(".")[0]! : c.do.split(".")[0]!, st.subsystem);
  }
  return out;
}

/**
 * For "same part" links between subsystems (simulation.crossSubsystem: samePart): the part number of cycle c of
 * sequence k is c + offset[k]. Parts move through buffers one per cycle, in order: a subsystem that puts into a
 * buffer holding n parts at the start is n parts ahead of the one taking from it. The subsystem with the Part
 * complete step counts from 0; subsystems not joined by buffers to it also count from 0.
 */
export function partOffsets(project: ProjectFile, info: CycleInfo = cycleInfo(project)): number[] {
  const off: (number | undefined)[] = info.sequences.map(() => undefined);
  const seqOf = (stepIndex: number) => info.seqOfStep[stepIndex]!;
  const links: { from: number; to: number; diff: number }[] = [];
  for (const buf of project.buffers ?? []) {
    const put = new Set<number>();
    const take = new Set<number>();
    project.steps.forEach((s, i) => {
      if (s.putsInto === buf.id) put.add(seqOf(i));
      if (s.takesFrom === buf.id) take.add(seqOf(i));
    });
    for (const p of put)
      for (const t of take) {
        // offset(producer) = offset(consumer) + initial parts in the buffer
        links.push({ from: t, to: p, diff: buf.initial ?? 0 });
        links.push({ from: p, to: t, diff: -(buf.initial ?? 0) });
      }
  }
  const visit = (start: number) => {
    const queue = [start];
    while (queue.length) {
      const k = queue.shift()!;
      for (const l of links) if (l.from === k && off[l.to] === undefined) ((off[l.to] = off[k]! + l.diff), queue.push(l.to));
    }
  };
  off[info.final] = 0;
  visit(info.final);
  off.forEach((o, k) => {
    if (o === undefined) {
      off[k] = 0;
      visit(k);
    }
  });
  return off.map((o) => o ?? 0);
}
