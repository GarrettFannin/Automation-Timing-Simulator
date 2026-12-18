import { type Condition, forEachLeaf, describeCondition, stepNamer } from "../schema/condition.js";
import { type ProjectFile, type Step, handoff } from "../schema/project.js";
import { deviceOwners } from "../engine/cycle.js";

/**
 * Test bench: one subsystem run on its own. The buffers it takes parts from and puts parts into are fed and
 * emptied as chosen, and every test it makes on another subsystem (a handshake) is forced on or off.
 */
export type Supply = { mode: "ready" } | { mode: "every"; ms: number } | { mode: "none" };
export type Exit = { mode: "free" } | { mode: "every"; ms: number } | { mode: "never" };

export interface BenchOptions {
  /** Per buffer the subsystem takes from. Default: always a part ready. */
  supply: Record<string, Supply>;
  /** Per buffer the subsystem puts into. Default: always room. */
  exit: Record<string, Exit>;
  /** Per handshake (key from handshakesOf): forced on (true) or off (false). Default on. */
  forced: Record<string, boolean>;
  cycles: number;
}

export interface Handshake {
  key: string;
  text: string;
  /** Who it is about. */
  owner: string;
}

const keyOf = (leaf: Condition) => JSON.stringify(leaf);

/** Tests the subsystem makes on other subsystems' steps and devices (its steps' conditions and its devices' interlocks). */
export function handshakesOf(project: ProjectFile, sub: string): Handshake[] {
  const owners = deviceOwners(project);
  const subOfStep = new Map(project.steps.map((s) => [s.id, s.subsystem ?? ""]));
  const names = stepNamer(project.steps);
  const out = new Map<string, Handshake>();
  const visit = (c: Condition | undefined, seen = new Set<string>()) => {
    if (!c) return;
    forEachLeaf(c, (leaf) => {
      if ("signal" in leaf) {
        if (!seen.has(leaf.signal)) {
          seen.add(leaf.signal);
          visit(project.signals[leaf.signal], seen);
        }
        return;
      }
      const other = foreignOwner(leaf, sub, owners, subOfStep);
      if (other !== undefined) out.set(keyOf(leaf), { key: keyOf(leaf), text: describeCondition(leaf, names), owner: project.subsystems.find((x) => x.id === other)?.name ?? other });
    });
  };
  for (const s of project.steps.filter((x) => x.subsystem === sub)) {
    visit(s.startWhen);
    visit(s.completesWhen);
    for (const a of s.actions) if (typeof a !== "string") visit(a.startWhen);
  }
  for (const b of project.blocks) if (owners.get(b.id) === sub) for (const il of b.interlocks) visit(il.requires);
  return [...out.values()];
}

function foreignOwner(leaf: Condition, sub: string, owners: Map<string, string>, subOfStep: Map<string, string>): string | undefined {
  let other: string | undefined;
  if ("distance" in leaf) {
    const a = owners.get(leaf.block);
    other = a && a !== sub ? a : owners.get(leaf.distance.to);
  } else if ("block" in leaf) other = owners.get(leaf.block);
  else if ("step" in leaf) other = subOfStep.get(leaf.step);
  else if ("afterStep" in leaf) other = subOfStep.get(leaf.afterStep);
  else if ("after" in leaf) other = owners.get(leaf.after.split(".")[0]!);
  return other && other !== sub ? other : undefined;
}

/** The buffers a subsystem takes from and puts into. */
export function benchBuffers(project: ProjectFile, sub: string) {
  const steps = project.steps.filter((s) => s.subsystem === sub);
  const takes = [...new Set(steps.flatMap((s) => (s.takesFrom ? [handoff(s.takesFrom).buffer] : [])))];
  const puts = [...new Set(steps.flatMap((s) => (s.putsInto ? [handoff(s.putsInto).buffer] : [])))];
  return { takes, puts };
}

/** The machine to simulate for the bench, and the function that forces the handshakes. */
export function benchProject(project: ProjectFile, sub: string, o: BenchOptions): { project: ProjectFile; forced: (leaf: Condition) => boolean | undefined } {
  const { takes, puts } = benchBuffers(project, sub);
  const extraSubs: ProjectFile["subsystems"] = [];
  const extraSteps: Step[] = [];
  const extraBlocks: ProjectFile["blocks"] = [];
  const taken = new Set([...project.subsystems.map((x) => x.id), ...project.blocks.map((x) => x.id), ...project.steps.map((x) => x.id)]);
  const unique = (base: string) => {
    let id = base;
    for (let n = 2; taken.has(id); n++) id = `${base}${n}`;
    taken.add(id);
    return id;
  };
  const feeder = (buffer: string, ms: number, dir: "put" | "take") => {
    const sid = unique(dir === "put" ? `Supply_${buffer}` : `Exit_${buffer}`);
    const bid = unique(dir === "put" ? `Feeder_${buffer}` : `Taker_${buffer}`);
    const stepId = unique(dir === "put" ? `supply_${buffer.toLowerCase()}` : `exit_${buffer.toLowerCase()}`).toLowerCase();
    extraSubs.push({ id: sid, name: dir === "put" ? `Supply to ${buffer}` : `Exit from ${buffer}`, nextCycleStarts: "afterCycle" });
    extraBlocks.push({ id: bid, type: "timed_process@2", params: { process_time: ms, retentive: false }, positions: {}, interlocks: [], subsystem: sid });
    extraSteps.push({
      id: stepId,
      name: dir === "put" ? `Part arrives in ${buffer}` : `Part taken from ${buffer}`,
      subsystem: sid,
      actions: [`${bid}.run`],
      ...(dir === "put" ? { putsInto: buffer } : { takesFrom: buffer }),
    });
  };
  const keepTake = new Set<string>();
  const keepPut = new Set<string>();
  for (const b of takes) {
    const s = o.supply[b] ?? { mode: "ready" };
    if (s.mode === "every") {
      feeder(b, s.ms, "put");
      keepTake.add(b);
    } else if (s.mode === "none") keepTake.add(b);
  }
  for (const b of puts) {
    const e = o.exit[b] ?? { mode: "free" };
    if (e.mode === "every") {
      feeder(b, e.ms, "take");
      keepPut.add(b);
    } else if (e.mode === "never") keepPut.add(b);
  }
  const own = project.steps.filter((s) => s.subsystem === sub).map((s) => {
    const x: Step = { ...s };
    if (x.takesFrom && !keepTake.has(handoff(x.takesFrom).buffer)) delete x.takesFrom;
    if (x.putsInto && !keepPut.has(handoff(x.putsInto).buffer)) delete x.putsInto;
    return x;
  });
  // the subsystem under test makes the parts: its part-complete steps count; none marked: its last step
  const marked = own.some((s) => s.partComplete !== undefined);
  if (!marked) own[own.length - 1] = { ...own[own.length - 1]!, partComplete: true };
  for (const s of extraSteps) delete s.partComplete;
  const subDef = project.subsystems.find((x) => x.id === sub)!;
  const owners = deviceOwners(project);
  const subOfStep = new Map(project.steps.map((s) => [s.id, s.subsystem ?? ""]));
  const keep = new Set([...own.flatMap((s) => s.actions.map((a) => (typeof a === "string" ? a : a.do).split(".")[0]!))]);
  const bench: ProjectFile = {
    ...project,
    simulation: { cycles: o.cycles, nextCycleStarts: project.simulation.nextCycleStarts },
    // feeders first, the subsystem under test last (it is the one whose cycles are counted)
    subsystems: [...extraSubs, subDef],
    buffers: project.buffers.filter((b) => keepTake.has(b.id) || keepPut.has(b.id)),
    blocks: [
      ...project.blocks.map((b) => (keep.has(b.id) || owners.get(b.id) === sub ? { ...b } : { ...b, interlocks: [], inWhen: undefined, resetWhen: undefined })),
      ...extraBlocks,
    ],
    steps: [...extraSteps, ...own],
    rules: [],
  };
  const forced = (leaf: Condition) => {
    if (foreignOwner(leaf, sub, owners, subOfStep) === undefined) return undefined;
    return o.forced[keyOf(leaf)] ?? true;
  };
  return { project: bench, forced };
}
