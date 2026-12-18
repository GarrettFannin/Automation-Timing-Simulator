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
  const groups: { id: string; name: string; indices: number[]; nextCycleStarts?: "afterCycle" | "free"; cycleCompleteStep?: string }[] = subs.length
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
 * sequence) is done"; for a sequence's first step with nextCycleStarts afterCycle, also "the cycle-complete step is
 * done for the previous cycle".
 */
export function effectiveStart(project: ProjectFile, index: number, info: CycleInfo = cycleInfo(project)): Condition | undefined {
  const steps = project.steps;
  const prev = info.prevInSeq[index];
  const own = steps[index]!.startWhen ?? (prev !== undefined ? { step: steps[prev]!.id, is: "done" as const } : undefined);
  const seq = info.sequences[info.seqOfStep[index]!]!;
  if (seq.indices[0] !== index || seq.nextCycleStarts !== "afterCycle") return own;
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
