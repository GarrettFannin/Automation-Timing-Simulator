import type { Condition } from "../schema/condition.js";
import type { ProjectFile } from "../schema/project.js";

/**
 * How a machine's cycle is set up: which steps finish parts, which step completes the cycle,
 * when the next cycle may start, and how many cycles to run.
 *
 * A cycle is one pass through the step list. It can finish one part or several (every step marked
 * partComplete counts, with its count).
 */
export interface CycleInfo {
  /** Steps that finish parts, with how many each finishes, in list order (the last step if none is marked). */
  partSteps: { id: string; index: number; count: number }[];
  partsPerCycle: number;
  /** Steps where workpieces enter, with how many (the first step, with parts per cycle, if none is marked). */
  loadSteps: { id: string; index: number; count: number }[];
  partsLoadedPerCycle: number;
  cycleCompleteStep: string;
  nextCycleStarts: "afterCycle" | "free";
  /** Cycles the simulation runs: the cycles asked for, or enough to make the parts asked for (at least 2). */
  cyclesToRun: number;
  /** Parts the run is asked to make ("time to make all parts" is measured to the last of these). */
  partsWanted: number;
}

export function cycleInfo(project: ProjectFile): CycleInfo {
  const steps = project.steps;
  let partSteps = steps.flatMap((s, index) =>
    s.partComplete === undefined ? [] : [{ id: s.id, index, count: s.partComplete === true ? 1 : s.partComplete }],
  );
  // none marked: the last step finishes one part (as in files before 00.10.00)
  if (!partSteps.length) partSteps = [{ id: steps[steps.length - 1]!.id, index: steps.length - 1, count: 1 }];
  const partsPerCycle = partSteps.reduce((n, s) => n + s.count, 0);
  let loadSteps = steps.flatMap((s, index) =>
    s.partLoaded === undefined ? [] : [{ id: s.id, index, count: s.partLoaded === true ? 1 : s.partLoaded }],
  );
  // none marked: every part of the cycle enters at the first step
  if (!loadSteps.length) loadSteps = [{ id: steps[0]!.id, index: 0, count: partsPerCycle }];
  const partsLoadedPerCycle = loadSteps.reduce((n, s) => n + s.count, 0);
  const sim = project.simulation;
  const perCycle = Math.max(1, partsPerCycle);
  const cycles = sim.cycles ?? Math.ceil((sim.parts ?? 12) / perCycle);
  const partsWanted = sim.cycles !== undefined ? sim.cycles * partsPerCycle : (sim.parts ?? 12);
  return {
    partSteps,
    partsPerCycle,
    loadSteps,
    partsLoadedPerCycle,
    cycleCompleteStep: sim.cycleCompleteStep ?? steps[steps.length - 1]!.id,
    nextCycleStarts: sim.nextCycleStarts,
    cyclesToRun: Math.max(2, cycles),
    partsWanted,
  };
}

/**
 * The start condition the simulation and the checks use for a step: its own startWhen, or "the step above is done";
 * for the first step with nextCycleStarts afterCycle, also "the cycle-complete step is done for the previous cycle".
 */
export function effectiveStart(project: ProjectFile, index: number, info: CycleInfo = cycleInfo(project)): Condition | undefined {
  const steps = project.steps;
  const own = steps[index]!.startWhen ?? (index > 0 ? { step: steps[index - 1]!.id, is: "done" as const } : undefined);
  if (index !== 0 || info.nextCycleStarts !== "afterCycle") return own;
  const gate: Condition = { step: info.cycleCompleteStep, is: "done", part: "previous" };
  if (!own) return gate;
  return "all" in own ? { all: [...own.all, gate] } : { all: [own, gate] };
}
