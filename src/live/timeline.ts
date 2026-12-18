import type { BlockDefinition } from "../schema/block.js";
import type { ProjectFile } from "../schema/project.js";
import type { BlockLibrary } from "../load.js";
import { definitionFor } from "../validateProject.js";
import { buildModel } from "../engine/model.js";
import { positionAt } from "../engine/motion.js";
import type { ActionRecord, SimRun, StepRecord } from "../engine/simulate.js";
import { cycleInfo, deviceOwners } from "../engine/cycle.js";
import { flowNumbers } from "../edit/flowNumbers.js";

/**
 * What the machine is doing at any moment of a simulation run, for the Live view: active steps, device states,
 * positions, I/O bits, buffer levels and what each subsystem is doing. Built once per run; every query is a lookup.
 */
export interface Live {
  run: SimRun;
  end: number;
  /** Step numbers in the starts-when flow (see flowNumbers). */
  numbers: Map<string, string>;
  subsystems: { id: string; name: string; steps: string[]; devices: string[] }[];
  devices: LiveDevice[];
  /** Steps of a subsystem ("" = the whole machine without subsystems) in list order. */
  stepsOf(sub: string): { id: string; name: string }[];
  /** Step records running at t (a step can run for two cycles at once when cycles overlap). */
  activeSteps(t: number): StepRecord[];
  /** The latest record of a step that started at or before t. */
  lastOf(step: string, t: number): StepRecord | undefined;
  stateAt(block: string, t: number): string;
  ioAt(ref: string, t: number): boolean;
  actionAt(block: string, t: number): ActionRecord | undefined;
  positionAt(block: string, t: number): number;
  commandedAt(block: string, t: number): number;
  bufferAt(id: string, t: number): number;
  partsOutAt(t: number): number;
  partsInAt(t: number): number;
  subsystemAt(id: string, t: number): { status: "running" | "starved" | "blocked" | "waiting" | "finished"; step?: string; buffer?: string; cycle?: number };
}

export interface LiveDevice {
  id: string;
  label: string;
  def?: BlockDefinition;
  /** Card to draw: axis track, cylinder stroke, timer bits, or a generic state card. */
  kind: "axis" | "cylinder" | "timer" | "generic";
  subsystem?: string;
  /** Axis: named positions and the travel range. */
  positions: Record<string, number>;
  range: [number, number];
  /** Timer-like: the preset (typical), ms, and whether a stop keeps the time (RTO). */
  preset?: number;
  retentive?: boolean;
  io: { id: string; direction: string; description: string }[];
}

/** Last value at or before t in a time-sorted list (binary search). */
function at<T>(list: { t: number; v: T }[], t: number, initial: T): T {
  let lo = 0;
  let hi = list.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (list[mid]!.t <= t) {
      ans = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return ans < 0 ? initial : list[ans]!.v;
}

export function buildLive(project: ProjectFile, library: BlockLibrary, run: SimRun): Live {
  const model = buildModel(project, library, "typ");
  const info = cycleInfo(project);
  const owners = deviceOwners(project);
  const states = new Map<string, { t: number; v: string }[]>();
  const io = new Map<string, { t: number; v: boolean }[]>();
  const commanded = new Map<string, { t: number; v: number }[]>();
  for (const e of run.trace) {
    if (e.kind === "state" && typeof e.value === "string") (states.get(e.ref) ?? states.set(e.ref, []).get(e.ref)!).push({ t: e.t, v: e.value });
    else if (e.kind === "state" && e.ref.endsWith(".commanded") && typeof e.value === "number") {
      const id = e.ref.slice(0, -".commanded".length);
      (commanded.get(id) ?? commanded.set(id, []).get(id)!).push({ t: e.t, v: e.value });
    } else if (e.kind === "io") (io.get(e.ref) ?? io.set(e.ref, []).get(e.ref)!).push({ t: e.t, v: e.value === true });
  }
  const moves = new Map<string, SimRun["moves"]>();
  for (const m of run.moves) (moves.get(m.block) ?? moves.set(m.block, []).get(m.block)!).push(m);
  const actionsBy = new Map<string, ActionRecord[]>();
  for (const a of run.actions) (actionsBy.get(a.block) ?? actionsBy.set(a.block, []).get(a.block)!).push(a);
  const stepsBy = new Map<string, StepRecord[]>();
  for (const s of run.steps) (stepsBy.get(s.step) ?? stepsBy.set(s.step, []).get(s.step)!).push(s);
  for (const list of stepsBy.values()) list.sort((a, b) => (a.startedAt ?? Infinity) - (b.startedAt ?? Infinity));
  const buffers = new Map(run.buffers.map((b) => [b.id, b.levels.map(([t, v]) => ({ t, v }))]));
  const outs = run.partsOut.map((p) => ({ t: p.t, v: p.total }));
  const ins = run.partsIn.map((p) => ({ t: p.t, v: p.total }));

  const devices: LiveDevice[] = project.blocks.map((b) => {
    const def = definitionFor(library, b.type);
    const m = model.blocks.get(b.id);
    const isTimer = !!def?.drive && def.params.some((p) => p.id === "retentive");
    const kind: LiveDevice["kind"] = def?.axis ? "axis" : def?.type === "pneumatic_cylinder" ? "cylinder" : isTimer ? "timer" : "generic";
    const pos = Object.values(b.positions);
    const targets = run.moves.filter((x) => x.block === b.id).flatMap((x) => [x.profile.from, x.profile.to]);
    const all = [...pos, ...targets, m?.startPosition ?? 0];
    const runAction = def?.drive ? def.actions.find((a) => a.id === def.drive!.run) : undefined;
    const phase = runAction?.phases[0];
    const preset = phase && "duration" in phase ? (typeof phase.duration === "number" ? phase.duration : m?.num[phase.duration]) : undefined;
    return {
      id: b.id,
      label: b.label ?? b.id,
      def,
      kind,
      subsystem: owners.get(b.id),
      positions: b.positions,
      range: [Math.min(...all), Math.max(...all, Math.min(...all) + 1)],
      ...(preset !== undefined ? { preset } : {}),
      ...(b.params["retentive"] === true ? { retentive: true } : {}),
      io: (def?.io ?? []).map((x) => ({ id: x.id, direction: x.direction, description: x.description })),
    };
  });
  const initialState = (id: string) => model.blocks.get(id)?.initialState ?? "";
  const startPos = (id: string) => model.blocks.get(id)?.startPosition ?? 0;

  const subs = info.sequences.map((sq) => ({
    id: sq.id,
    name: sq.name,
    steps: sq.indices.map((i) => project.steps[i]!.id),
    devices: devices.filter((d) => (sq.id ? d.subsystem === sq.id : true)).map((d) => d.id),
  }));

  return {
    run,
    end: run.endTime,
    numbers: flowNumbers(project),
    subsystems: project.subsystems.length ? subs.filter((s) => s.id) : [],
    devices,
    stepsOf: (sub) => project.steps.filter((s) => (sub ? s.subsystem === sub : true)).map((s) => ({ id: s.id, name: s.name ?? s.id })),
    activeSteps: (t) => run.steps.filter((s) => s.startedAt !== undefined && s.startedAt <= t && (s.doneAt === undefined || t < s.doneAt)),
    lastOf: (step, t) => {
      const list = stepsBy.get(step) ?? [];
      let best: StepRecord | undefined;
      for (const s of list) if (s.startedAt !== undefined && s.startedAt <= t) best = s;
      return best;
    },
    stateAt: (block, t) => at(states.get(block) ?? [], t, initialState(block)),
    ioAt: (ref, t) => at(io.get(ref) ?? [], t, false),
    actionAt: (block, t) => (actionsBy.get(block) ?? []).find((a) => a.startedAt <= t && t < a.doneAt),
    positionAt: (block, t) => {
      const list = moves.get(block) ?? [];
      let pos = startPos(block);
      for (const m of list) {
        if (m.profile.t0 > t) break;
        pos = positionAt(m.profile, Math.min(t, m.profile.t0 + m.profile.durationMs));
      }
      return pos;
    },
    commandedAt: (block, t) => at(commanded.get(block) ?? [], t, startPos(block)),
    bufferAt: (id, t) => at(buffers.get(id) ?? [], t, 0),
    partsOutAt: (t) => at(outs, t, 0),
    partsInAt: (t) => at(ins, t, 0),
    subsystemAt: (id, t) => {
      const sub = run.subsystems.find((s) => s.id === id);
      const own = new Set(subs.find((s) => s.id === id)?.steps ?? []);
      const active = run.steps.filter((s) => own.has(s.step) && s.startedAt !== undefined && s.startedAt <= t && (s.doneAt === undefined || t < s.doneAt));
      if (active.length) return { status: "running", step: active[active.length - 1]!.step, cycle: active[active.length - 1]!.part };
      const w = sub?.waits.find((x) => x.from <= t && (x.to === undefined || t < x.to));
      if (w) return { status: w.kind, step: w.step, buffer: w.buffer, cycle: w.cycle };
      const done = sub ? sub.cycleDone.every((x) => x !== undefined && x <= t) : false;
      return { status: done ? "finished" : "waiting" };
    },
  };
}
