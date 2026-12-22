import type { Action, At } from "../schema/block.js";
import { type AxisDistance, type Condition, describeCondition, forEachLeaf, inRange, stepNamer } from "../schema/condition.js";
import type { Step } from "../schema/project.js";
import type { RangeInput } from "../schema/time.js";
import { callTarget } from "../validateProject.js";
import { type ConditionWorld, type StepStatus, evaluate, unmet } from "./conditions.js";
import { type MachineModel, type BlockModel, pick } from "./model.js";
import { type MoveProfile, planMove, positionAt, timeAtPosition } from "./motion.js";
import { cycleInfo, effectiveStart, partOffsets, sequenceCycles } from "./cycle.js";
import { handoff } from "../schema/project.js";

/**
 * Event-driven simulation of several parts going through the machine.
 *
 * Timing model (see docs/engine.md):
 * - A step starts one PLC reaction after its condition becomes true (input delay + one scan).
 * - An action starts on its device one output delay after it is requested, once the device is free.
 *   A device does one action at a time; requests queue in order.
 * - Actions run their phases; a move phase takes distance / speed with acceleration.
 * - Moments (started, done, clear_for_motion...) are recorded per part so steps can wait for them.
 */

export interface TraceEvent {
  t: number;
  part: number;
  kind: "step-start" | "step-done" | "action-start" | "action-done" | "state" | "io" | "moment" | "part-out" | "part-in" | "action-stopped";
  ref: string;
  value?: string | number | boolean;
}

export interface StepRecord {
  step: string;
  name: string;
  part: number;
  /** When the step's turn came in the sequence (its step conditions were met). */
  readyAt?: number;
  startedAt?: number;
  doneAt?: number;
  /** Time between its turn coming and it starting, beyond the normal PLC reaction. */
  waitMs: number;
  /** What it was waiting for, when it waited. */
  waitedFor: string[];
  /** Machines with subsystems: the subsystem it belongs to. */
  subsystem?: string;
}

export interface ActionRecord {
  block: string;
  action: string;
  step: string;
  part: number;
  requestedAt: number;
  startedAt: number;
  doneAt: number;
  /** Time spent waiting for the device to be free (not counting interlock holds). */
  queuedMs: number;
  /** Time held by an interlock before it could start. */
  heldMs: number;
  /** The interlock condition that held it, as text. */
  heldBy?: string;
  /** Stopped or reset part-way (its done moment did not happen). */
  stopped?: "stop" | "reset";
  /** Started by the device's "IN when" condition instead of a step. step is then "<device>.IN". */
  byRung?: boolean;
  /** A retentive action carried on from this much time kept from before (ms). */
  keptMs?: number;
  /** What the action did in this step, in words (from the step). */
  label?: string;
}

export interface RuleViolation {
  rule: string;
  t: number;
  /** Devices in the rule and their state at that moment, with the part and step that last moved them. */
  detail: string;
}

export interface PartOut {
  t: number;
  /** Cycle index, 0-based. */
  cycle: number;
  step: string;
  /** Parts this step finished at that moment. */
  count: number;
  /** Parts finished so far, this one included. */
  total: number;
}

export interface StuckReport {
  at: number;
  lines: string[];
}

/** One subsystem's run: its cycles and the time it waited at buffers. */
export interface SubsystemRun {
  id: string;
  name: string;
  cycles: number;
  partsPerCycle: number;
  /** Per cycle: when its first step started and when its cycle-complete step finished. */
  cycleStart: (number | undefined)[];
  cycleDone: (number | undefined)[];
  /**
   * Times it waited at a buffer with everything else ready: starved (no part to take) or blocked (no room to put).
   * to is undefined if it was still waiting when the run ended.
   */
  waits: { kind: "starved" | "blocked"; buffer: string; step: string; cycle: number; from: number; to?: number }[];
}

export interface BufferRun {
  id: string;
  name: string;
  capacity: number;
  /** Level after every change, from the start: [time, parts]. */
  levels: [number, number][];
}

export interface SimRun {
  mode: MachineModel["mode"];
  status: "ok" | "stuck" | "fault" | "limit";
  message?: string;
  stuck?: StuckReport;
  /** Moments a "never" rule became true (collisions). */
  violations: RuleViolation[];
  /** Things that ran but look like modelling mistakes (key identifies the problem across parts and modes). */
  warnings: { key: string; text: string }[];
  endTime: number;
  /** Cycles simulated (one cycle = one pass through the steps). Records call a cycle's index "part" (0-based). */
  cycles: number;
  /** Per cycle: when its last part-complete step finished (its cycle-complete step if no step completes a part). */
  cycleDone: (number | undefined)[];
  /** Per cycle: when its first step started. */
  cycleStart: (number | undefined)[];
  /** Every finished part, in time order: when, which cycle and step, and the running total. */
  partsOut: PartOut[];
  /** Every workpiece entering the machine (steps marked partLoaded), same form. */
  partsIn: PartOut[];
  steps: StepRecord[];
  actions: ActionRecord[];
  trace: TraceEvent[];
  /** Machines with subsystems: one entry per subsystem (empty otherwise). */
  subsystems: SubsystemRun[];
  /** Every axis move with its motion profile, so a position can be shown at any time (only with the trace). */
  moves: { block: string; profile: MoveProfile }[];
  buffers: BufferRun[];
}

interface Call {
  index: number;
  block: string;
  action: string;
  to?: string | number;
  cond?: Condition;
  status: "idle" | "wait" | "queued" | "running" | "done";
  heldSince?: number;
  heldMs?: number;
  heldBy?: string;
  requestedAt?: number;
  startedAt?: number;
  doneAt?: number;
  stopped?: "stop" | "reset";
  keptMs?: number;
  /** Time given in the step for this call (ms), and what it does in words. */
  time?: number;
  label?: string;
}

interface StepRT {
  step: Step;
  index: number;
  /** Its sequence (index in info.sequences). */
  seq: number;
  /** Beyond the cycles its sequence runs: never runs, counts as done. */
  extra?: boolean;
  /** Since when it has been ready except for a buffer (starved or blocked). */
  bufferWait?: { kind: "starved" | "blocked"; buffer: string; from: number };
  part: number;
  status: StepStatus;
  cond?: Condition;
  readyAt?: number;
  waitedFor: string[];
  startedAt?: number;
  doneAt?: number;
  calls: Call[];
}

interface BlockRT {
  m: BlockModel;
  state: string;
  /** Which part's action last changed the state, and in which step. */
  stateBy?: { part: number; step: string; action: string };
  pos: number;
  /** Target of the move last started (start position before any move). */
  commanded: number;
  motion?: MoveProfile;
  owner?: { step: StepRT; call: Call };
  queue: { step: StepRT; call: Call }[];
  interlocks: MachineModel["project"]["blocks"][number]["interlocks"];
  io: Map<string, boolean>;
  /** Counts actions started; scheduled events of an action that was stopped check it and do nothing. */
  runId: number;
  /** The timed action running now (for stop and reset). */
  run?: { step: StepRT; call: Call; action: string; t0: number };
  /** Elapsed time kept by a retentive (RTO) action after a stop, per action. */
  kept: Map<string, number>;
  /** Last value of the device's "IN when" and "reset when" (rung-style drive). */
  rungIn: boolean;
  rungReset: boolean;
  inst: MachineModel["project"]["blocks"][number];
}

class EventQueue {
  private heap: { t: number; seq: number; fn: () => void }[] = [];
  private seq = 0;
  get size() {
    return this.heap.length;
  }
  peekTime() {
    return this.heap[0]?.t;
  }
  push(t: number, fn: () => void) {
    const h = this.heap;
    h.push({ t, seq: this.seq++, fn });
    let i = h.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (this.less(h[i]!, h[p]!)) {
        [h[i], h[p]] = [h[p]!, h[i]!];
        i = p;
      } else break;
    }
  }
  pop() {
    const h = this.heap;
    const top = h[0]!;
    const last = h.pop()!;
    if (h.length) {
      h[0] = last;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1;
        const r = l + 1;
        let m = i;
        if (l < h.length && this.less(h[l]!, h[m]!)) m = l;
        if (r < h.length && this.less(h[r]!, h[m]!)) m = r;
        if (m === i) break;
        [h[i], h[m]] = [h[m]!, h[i]!];
        i = m;
      }
    }
    return top;
  }
  private less(a: { t: number; seq: number }, b: { t: number; seq: number }) {
    return a.t < b.t || (a.t === b.t && a.seq < b.seq);
  }
}

export interface SimulateOptions {
  /** Cycles to run (default: from the project's simulation settings). */
  cycles?: number;
  /** Record the full event trace (default true). Analyses that run many simulations turn it off. */
  trace?: boolean;
  maxTimeMs?: number;
  maxEvents?: number;
  /** Test bench: tests forced on or off (see ConditionWorld.forced). */
  forced?: (leaf: Condition) => boolean | undefined;
}

export function simulate(model: MachineModel, options: SimulateOptions = {}): SimRun {
  const project = model.project;
  const steps = project.steps;
  const info = cycleInfo(project);
  const seqCycles = sequenceCycles(info, options.cycles);
  const nParts = Math.max(...seqCycles);
  const multi = info.sequences.length > 1;
  const maxTime = options.maxTimeMs ?? 24 * 3600 * 1000;
  const maxEvents = options.maxEvents ?? 2_000_000;
  const partCount = new Map(info.partSteps.map((p) => [p.id, p.count]));
  const loadCount = new Map(info.loadSteps.map((p) => [p.id, p.count]));
  const partsOut: PartOut[] = [];
  const partsIn: PartOut[] = [];
  /** Steps as the person named them, for every message. */
  const nameIndex = new Map(steps.map((x, i) => [x.id, i]));
  /** Steps are called by their title (id) in every message. */
  const nameOf = (id: string) => (nameIndex.has(id) ? id : id);
  const reactionMs = model.inputDelayMs + model.scanMs;

  const q = new EventQueue();
  const trace: TraceEvent[] = [];
  const actions: ActionRecord[] = [];
  const moves: SimRun["moves"] = [];
  const moments = new Map<string, number>();
  let now = 0;
  const warnings = new Map<string, string>();
  let aborted: { status: SimRun["status"]; message: string } | undefined;

  // ---- runtime state
  const blocks = new Map<string, BlockRT>();
  for (const m of model.blocks.values()) {
    const inst = project.blocks.find((b) => b.id === m.id)!;
    blocks.set(m.id, {
      m,
      state: m.initialState,
      pos: m.startPosition,
      commanded: m.startPosition,
      queue: [],
      io: new Map(),
      interlocks: inst.interlocks,
      runId: 0,
      kept: new Map(),
      rungIn: false,
      rungReset: false,
      inst,
    });
  }
  const stepIndex = new Map(steps.map((s, i) => [s.id, i]));
  const rt: StepRT[][] = [];
  for (let part = 0; part < nParts; part++) {
    rt.push(
      steps.map((step, index) => ({
        step,
        index,
        seq: info.seqOfStep[index]!,
        ...(part >= seqCycles[info.seqOfStep[index]!]! ? { extra: true } : {}),
        part,
        status: (part >= seqCycles[info.seqOfStep[index]!]! ? "done" : "pending") as StepStatus,
        cond: effectiveStart(project, index, info),
        waitedFor: [],
        calls: step.actions.map((call, ci) => {
          const { block, action, to } = callTarget(call);
          const time = model.callTimes.get(`${step.id}#${ci}`);
          return {
            index: ci,
            block,
            action,
            to,
            cond: typeof call === "string" ? undefined : call.startWhen,
            ...(time !== undefined ? { time } : {}),
            ...(typeof call !== "string" && call.label ? { label: call.label } : {}),
            status: "idle" as const,
          };
        }),
      })),
    );
  }

  // ---- which delays and position thresholds the conditions use (for wake-ups)
  const delaysByMoment = new Map<string, Set<number>>();
  const thresholdsByBlock = new Map<string, Set<number>>();
  /** Distance tests between two axes (actual positions): their limits are crossed while either moves. */
  const distanceTests: { a: string; d: AxisDistance }[] = [];
  const delayMs = (c: { delay?: unknown }) => (c.delay === undefined ? 0 : pick(c.delay as RangeInput, "time", model.mode));
  const noteCondition = (c: Condition | undefined, seen = new Set<string>()) => {
    if (!c) return;
    forEachLeaf(c, (leaf) => {
      if ("signal" in leaf) {
        if (!seen.has(leaf.signal)) {
          seen.add(leaf.signal);
          noteCondition(project.signals[leaf.signal], seen);
        }
      } else if ("distance" in leaf) {
        if (!leaf.distance.commanded) distanceTests.push({ a: leaf.block, d: leaf.distance });
      } else if ("position" in leaf) {
        const set = thresholdsByBlock.get(leaf.block) ?? new Set<number>();
        if (leaf.position.below !== undefined) set.add(leaf.position.below);
        if (leaf.position.above !== undefined) set.add(leaf.position.above);
        thresholdsByBlock.set(leaf.block, set);
      } else if ("after" in leaf || "afterStep" in leaf) {
        const key = "afterStep" in leaf ? `step:${leaf.afterStep}.${leaf.event}` : leaf.after;
        const set = delaysByMoment.get(key) ?? new Set<number>();
        set.add(delayMs(leaf));
        delaysByMoment.set(key, set);
      }
    });
  };
  for (const s of steps) {
    noteCondition(s.startWhen);
    noteCondition(s.completesWhen);
    for (const call of s.actions) if (typeof call !== "string") noteCondition(call.startWhen);
  }
  for (const inst of project.blocks) for (const il of inst.interlocks) noteCondition(il.requires);
  for (const rule of project.rules) noteCondition(rule.never);
  for (const inst of project.blocks) {
    noteCondition(inst.inWhen);
    noteCondition(inst.resetWhen);
  }

  const wake = (t: number) => q.push(t, () => {});

  /**
   * When an axis starts to move, find when the distance to each axis it is compared with crosses a limit
   * (sampled over both moves, then narrowed down by bisection) and wake the simulation just after.
   */
  const posOf = (id: string, t: number) => {
    const x = blocks.get(id)!;
    return x.motion ? positionAt(x.motion, Math.min(t, x.motion.t0 + x.motion.durationMs)) : x.pos;
  };
  const wakeOnDistance = (moved: string) => {
    for (const { a, d } of distanceTests) {
      if (a !== moved && d.to !== moved) continue;
      const ends = [a, d.to]
        .map((id) => blocks.get(id)!.motion)
        .filter((m) => m !== undefined)
        .map((m) => m!.t0 + m!.durationMs);
      const tEnd = Math.max(now, ...ends);
      if (tEnd <= now) continue;
      const gap = (t: number) => Math.abs(posOf(a, t) - (posOf(d.to, t) + (d.offset ?? 0)));
      for (const limit of [d.below, d.above]) {
        if (limit === undefined) continue;
        const f = (t: number) => gap(t) - limit;
        const N = 64;
        let t0 = now;
        let f0 = f(t0);
        for (let k = 1; k <= N; k++) {
          const t1 = now + ((tEnd - now) * k) / N;
          const f1 = f(t1);
          if (f0 === 0 || f0 * f1 < 0) {
            let lo = t0;
            let hi = t1;
            for (let i = 0; i < 40; i++) {
              const mid = (lo + hi) / 2;
              if (f(lo) * f(mid) <= 0) hi = mid;
              else lo = mid;
            }
            wake(hi + 1e-6);
          }
          t0 = t1;
          f0 = f1;
        }
      }
    }
  };

  // ---- which sequence owns each device (the one whose steps command it, or its subsystem setting)
  const blockSeq = new Map<string, number>();
  for (const inst of project.blocks) {
    const k = inst.subsystem ? info.sequences.findIndex((q) => q.id === inst.subsystem) : -1;
    if (k >= 0) blockSeq.set(inst.id, k);
  }
  steps.forEach((st, i) => {
    for (const c of st.actions) {
      const b = callTarget(c).block;
      if (!blockSeq.has(b)) blockSeq.set(b, info.seqOfStep[i]!);
    }
  });
  /** The newest cycle a sequence has started. */
  const currentCycle = (seq: number) => {
    const first = info.sequences[seq]!.indices[0]!;
    for (let p = seqCycles[seq]! - 1; p > 0; p--) if (rt[p]![first]!.startedAt !== undefined) return p;
    return 0;
  };
  /**
   * Conditions name cycles relative to the step's own ("this cycle", "previous cycle"). Steps and devices of another
   * subsystem run their own cycles: for them, "this cycle" means that subsystem's newest cycle.
   */
  // "same part" links: follow the part through the buffers (simulation.crossSubsystem: samePart)
  const samePart = project.simulation.crossSubsystem === "samePart";
  const offsets = samePart ? partOffsets(project, info) : [];
  const remap = (seq: number, part: number, otherSeq: number | undefined, p: number) =>
    !multi || otherSeq === undefined || otherSeq === seq
      ? p
      : samePart
        ? p + offsets[seq]! - offsets[otherSeq]!
        : currentCycle(otherSeq) - (part - p);
  // A shared device's moments ("after RB1.done") are kept in its own subsystem's cycle numbers, whichever subsystem
  // commanded it, so they are read back for the right part.
  const momentPart = (b: BlockRT, seq: number, part: number) => {
    const home = blockSeq.get(b.m.id);
    return home === undefined || home === seq ? part : remap(seq, part, home, part);
  };
  const seqOfMoment = (key: string) =>
    key.startsWith("step:") ? info.seqOfStep[stepIndex.get(key.slice(5, key.lastIndexOf(".")))!] : blockSeq.get(key.split(".")[0]!);

  const world = (part: number, seq = info.final): ConditionWorld => ({
    forced: options.forced,
    now,
    part,
    blockState: (id) => blocks.get(id)!.state,
    blockPosition: (id) => {
      const b = blocks.get(id)!;
      return b.motion ? positionAt(b.motion, now) : b.pos;
    },
    blockCommanded: (id) => blocks.get(id)!.commanded,
    stepStatus: (id, p) => {
      const i = stepIndex.get(id)!;
      const q = remap(seq, part, info.seqOfStep[i], p);
      // a cycle the other subsystem has not got to (beyond its run): not started
      return q < 0 ? "none" : (rt[q]?.[i]?.status ?? "pending");
    },
    momentTime: (key, p) => moments.get(`${key}#${remap(seq, part, seqOfMoment(key), p)}`),
    delayMs,
    signal: (name) => project.signals[name]!,
    stepName: nameOf,
  });

  const keepTrace = options.trace ?? true;
  const record = (part: number, kind: TraceEvent["kind"], ref: string, value?: TraceEvent["value"]) => {
    if (keepTrace) trace.push({ t: now, part, kind, ref, value });
  };

  const moment = (key: string, part: number) => {
    moments.set(`${key}#${part}`, now);
    record(part, "moment", key);
    for (const d of delaysByMoment.get(key) ?? []) if (d > 0) wake(now + d);
  };

  const setState = (b: BlockRT, state: string, part: number) => {
    if (b.state === state) return;
    b.state = state;
    record(part, "state", b.m.id, state);
  };

  // ---- actions on devices
  const atTime = (at: At, action: Action, t0: number, phaseTimes: Map<string, [number, number]>, tEnd: number, b: BlockRT) => {
    if (at === "start") return t0;
    if (at === "end") return tEnd;
    if (typeof at === "string") {
      const [phase, edge] = at.split(".") as [string, "start" | "end"];
      const [s, e] = phaseTimes.get(phase)!;
      return edge === "start" ? s : e;
    }
    if ("phase" in at) {
      const [s, e] = phaseTimes.get(at.phase)!;
      const f = typeof at.fraction === "number" ? at.fraction : b.m.num[at.fraction]!;
      return s + f * (e - s);
    }
    return t0 + (typeof at.after === "number" ? at.after : b.m.num[at.after]!);
  };

  const finishCall = (b: BlockRT, step: StepRT, call: Call) => {
    call.status = "done";
    call.doneAt = now;
    record(step.part, "action-done", `${b.m.id}.${call.action}`);
    actions.push({
      block: b.m.id,
      action: call.action,
      step: step.step.id,
      part: step.part,
      requestedAt: call.requestedAt!,
      startedAt: call.startedAt!,
      doneAt: now,
      queuedMs: Math.max(0, call.startedAt! - call.requestedAt! - model.outputDelayMs - (call.heldMs ?? 0)),
      heldMs: call.heldMs ?? 0,
      heldBy: call.heldBy,
      ...(call.stopped ? { stopped: call.stopped } : {}),
      ...(call.keptMs ? { keptMs: call.keptMs } : {}),
      ...(call.label ? { label: call.label } : {}),
      ...(step.index < 0 ? { byRung: true } : {}),
    });
    if (b.run?.call === call) b.run = undefined;
    b.owner = undefined;
    startNext(b);
  };

  const runAction = (b: BlockRT, step: StepRT, call: Call) => {
    const action = b.m.def.actions.find((a) => a.id === call.action)!;
    const part = step.part;
    const mpart = momentPart(b, step.seq, part);
    const target = call.to === undefined ? undefined : typeof call.to === "number" ? call.to : b.m.positions[call.to]!;
    call.status = "running";
    call.startedAt = now;
    record(part, "action-start", `${b.m.id}.${action.id}`, target);
    const key = `${b.m.id}.${action.id}`;
    if (target !== undefined && b.m.def.axis && target !== b.commanded) {
      b.commanded = target;
      record(part, "state", `${b.m.id}.commanded`, target);
    }
    moment(`${key}.started`, mpart);

    const alreadyThere =
      (action.skipWhen === "inEndState" && b.state === action.endState) ||
      (action.skipWhen === "atTarget" && target !== undefined && Math.abs(b.pos - target) < 1e-9);
    if (alreadyThere && b.stateBy && b.stateBy.part !== part) {
      const w = `${key}#${step.step.id}`;
      const already = action.skipWhen === "atTarget" ? `at ${fmt(b.pos)} mm` : b.state;
      if (!warnings.has(w)) {
        warnings.set(
          w,
          `${key} in step "${nameOf(step.step.id)}" did nothing in cycle ${part + 1}: ${b.m.id} was already ${already} ` +
            `from cycle ${b.stateBy.part + 1} (step "${nameOf(b.stateBy.step)}"). Cycles are overlapping on this device: make the ` +
            `next cycle wait (Start: one cycle at a time), or add a condition on the previous cycle.`,
        );
      }
    }
    if (alreadyThere) {
      for (const e of action.events) moment(`${key}.${e.id}`, mpart);
      moment(`${key}.done`, mpart);
      finishCall(b, step, call);
      return;
    }
    if (action.from && !action.from.includes(b.state)) {
      aborted = {
        status: "fault",
        message: `${key} was commanded while ${b.m.id} was "${b.state}" (allowed from: ${action.from.join(", ")}). Step "${nameOf(step.step.id)}", cycle ${part + 1}, at ${fmt(now)} ms.`,
      };
      return;
    }

    // a retentive action carries on from the time it kept when it was stopped
    const keptMs = action.retainWhen && b.m.bool[action.retainWhen] ? (b.kept.get(action.id) ?? 0) : 0;
    b.kept.delete(action.id);
    if (keptMs) call.keptMs = keptMs;
    const t0 = now - keptMs;
    const runId = ++b.runId;
    /** Schedules fn unless this action is stopped first. Times already passed (kept time) happen now. */
    const at = (t: number, fn: () => void) =>
      q.push(Math.max(t, now), () => {
        if (b.runId === runId) fn();
      });
    b.run = { step, call, action: action.id, t0 };
    const phaseTimes = new Map<string, [number, number]>();
    let t = t0;
    let move: { profile: MoveProfile; phaseStart: number } | undefined;
    for (const phase of action.phases) {
      let dur: number;
      // a time given in the step replaces the device's own value for this call (actions with one timed phase)
      if ("duration" in phase) dur = call.time ?? (typeof phase.duration === "number" ? phase.duration : b.m.num[phase.duration]!);
      else {
        const profile = planMove(b.pos, target!, b.m.num[phase.move.speed]!, phase.move.accel ? b.m.num[phase.move.accel]! : 0, t);
        move = { profile, phaseStart: t };
        dur = profile.durationMs;
      }
      phaseTimes.set(phase.id, [t, t + dur]);
      t += dur;
    }
    const tEnd = t;
    const stateBefore = b.state;
    if (action.during) setState(b, action.during, part);
    b.stateBy = { part, step: step.step.id, action: action.id };

    if (move) {
      const { profile, phaseStart } = move;
      at(phaseStart, () => {
        b.motion = profile;
        if (keepTrace) moves.push({ block: b.m.id, profile });
        for (const x of thresholdsByBlock.get(b.m.id) ?? []) {
          const tc = timeAtPosition(profile, x);
          if (tc !== undefined) wake(tc + 1e-6);
        }
        wakeOnDistance(b.m.id);
      });
      at(phaseStart + profile.durationMs, () => {
        b.motion = undefined;
        b.pos = profile.to;
        record(part, "state", `${b.m.id}.position`, profile.to);
      });
    }
    for (const e of action.events) {
      at(atTime(e.at, action, t0, phaseTimes, tEnd, b), () => moment(`${key}.${e.id}`, mpart));
    }
    for (const s of action.io) {
      at(atTime(s.at, action, t0, phaseTimes, tEnd, b), () => {
        b.io.set(s.io, s.value);
        record(part, "io", `${b.m.id}.${s.io}`, s.value);
      });
    }
    at(tEnd, () => {
      if (action.endState) setState(b, action.endState, part);
      else if (action.during) setState(b, stateBefore, part);
      moment(`${key}.done`, mpart);
      finishCall(b, step, call);
    });
  };

  /** The first interlock that holds this action now, if any. */
  const blockingInterlock = (b: BlockRT, call: Call) => {
    for (const il of b.interlocks) {
      if (il.action !== call.action) continue;
      if (il.whenTarget) {
        const target = call.to === undefined ? undefined : typeof call.to === "number" ? call.to : b.m.positions[call.to]!;
        if (target === undefined || !inRange(target, il.whenTarget)) continue;
      }
      // a distance test on commanded positions compares this move's own target, not the one before
      const target = call.to === undefined ? undefined : typeof call.to === "number" ? call.to : b.m.positions[call.to]!;
      const w = { ...world(0), ...(target !== undefined ? { pendingTarget: { block: b.m.id, target } } : {}) };
      if (!evaluate(il.requires, w)) return { il, why: unmet(il.requires, w).join("; ") };
    }
    return undefined;
  };

  /** Starts the next queued action on a free device, unless an interlock holds it. Returns true if one started. */
  const startNext = (b: BlockRT): boolean => {
    if (b.owner) return false;
    const next = b.queue[0];
    if (!next) return false;
    const blocked = blockingInterlock(b, next.call);
    if (blocked) {
      const name = blocked.il.name ?? `${b.m.id}.${next.call.action} interlock`;
      if (blocked.il.onBlocked === "fault") {
        aborted = {
          status: "fault",
          message: `${name}: ${b.m.id}.${next.call.action} was commanded (step "${nameOf(next.step.step.id)}", cycle ${next.step.part + 1}) at ${fmt(now)} ms while its interlock was off: ${blocked.why}`,
        };
        return false;
      }
      if (next.call.heldSince === undefined) {
        next.call.heldSince = now;
        next.call.heldBy = blocked.why;
        record(next.step.part, "moment", `${b.m.id}.${next.call.action}.held`, blocked.why);
      }
      return false;
    }
    if (next.call.heldSince !== undefined) {
      next.call.heldMs = (next.call.heldMs ?? 0) + (now - next.call.heldSince);
      next.call.heldSince = undefined;
      record(next.step.part, "moment", `${b.m.id}.${next.call.action}.released`);
    }
    b.queue.shift();
    b.owner = next;
    q.push(now + model.outputDelayMs, () => runAction(b, next.step, next.call));
    return true;
  };

  /**
   * A stop or reset action: acts at once, without waiting for the device.
   * Stop: the running action ends now (its step can finish; its done moment does not happen). A retentive
   * action keeps the time it ran; otherwise the time is cleared and the stop's end state and outputs apply.
   * A retentive device that is not running ignores a stop (its done stays on until a reset).
   * Reset: also clears the kept time, and always applies its end state and outputs.
   */
  const actNow = (b: BlockRT, act: Action, part: number, step?: StepRT, call?: Call) => {
    const mpart = step ? momentPart(b, step.seq, part) : part;
    const target = (act.stops ?? act.resets)!;
    const runDef = b.m.def.actions.find((a) => a.id === target)!;
    const retain = runDef.retainWhen ? b.m.bool[runDef.retainWhen] === true : false;
    const key = `${b.m.id}.${act.id}`;
    if (call) {
      call.status = "running";
      call.startedAt = now;
    }
    record(part, "action-start", key);
    moment(`${key}.started`, mpart);
    const running = b.run && b.run.action === target ? b.run : undefined;
    if (running) {
      b.runId++;
      const elapsed = now - running.t0;
      if (act.stops && retain) b.kept.set(target, elapsed);
      else b.kept.delete(target);
      running.call.stopped = act.stops ? "stop" : "reset";
      record(running.step.part, "action-stopped", `${b.m.id}.${target}`, elapsed);
      b.run = undefined;
      finishCall(b, running.step, running.call);
    } else if (act.resets || !retain) {
      b.kept.delete(target);
    }
    if (running || act.resets || !retain) {
      if (act.endState) setState(b, act.endState, part);
      for (const o of act.io) {
        b.io.set(o.io, o.value);
        record(part, "io", `${b.m.id}.${o.io}`, o.value);
      }
    }
    record(part, "action-done", key);
    moment(`${key}.done`, mpart);
    if (call && step) {
      call.status = "done";
      call.doneAt = now;
      actions.push({
        block: b.m.id,
        action: act.id,
        step: step.step.id,
        part: step.part,
        requestedAt: call.requestedAt!,
        startedAt: now,
        doneAt: now,
        queuedMs: 0,
        heldMs: 0,
        ...(step.index < 0 ? { byRung: true } : {}),
      });
    }
  };

  const request = (step: StepRT, call: Call) => {
    const b = blocks.get(call.block)!;
    const act = b.m.def.actions.find((a) => a.id === call.action)!;
    call.status = "queued";
    call.requestedAt = now;
    if (act.stops || act.resets) {
      q.push(now + model.outputDelayMs, () => actNow(b, act, step.part, step, call));
      return;
    }
    b.queue.push({ step, call });
    startNext(b);
  };

  // ---- buffers: part handoff between subsystems
  const buffers = new Map(
    (project.buffers ?? []).map((bf) => [
      bf.id,
      { def: bf, count: bf.initial, reserved: 0, levels: [[0, bf.initial]] as [number, number][] },
    ]),
  );
  type BufRT = typeof buffers extends Map<string, infer V> ? V : never;
  const seqWaits: SubsystemRun["waits"][] = info.sequences.map(() => []);
  const setLevel = (bf: BufRT, n: number, part: number) => {
    bf.count = n;
    bf.levels.push([now, n]);
    record(part, "state", `${bf.def.id}.level`, n);
  };
  /** What stops a step that is otherwise ready: no part to take, or no room to put. */
  const bufferShort = (s: StepRT): { kind: "starved" | "blocked"; buffer: string } | undefined => {
    if (s.step.takesFrom) {
      const h = handoff(s.step.takesFrom);
      const bf = buffers.get(h.buffer);
      if (bf && bf.count < h.count) return { kind: "starved", buffer: h.buffer };
    }
    if (s.step.putsInto) {
      const h = handoff(s.step.putsInto);
      const bf = buffers.get(h.buffer);
      if (bf && bf.def.capacity - bf.count - bf.reserved < h.count) return { kind: "blocked", buffer: h.buffer };
    }
    return undefined;
  };
  /** A starting step takes its part(s) now and keeps room for what it will put when it is done. */
  const claimBuffers = (s: StepRT) => {
    if (s.step.takesFrom) {
      const h = handoff(s.step.takesFrom);
      const bf = buffers.get(h.buffer);
      if (bf) setLevel(bf, bf.count - h.count, s.part);
    }
    if (s.step.putsInto) {
      const bf = buffers.get(handoff(s.step.putsInto).buffer);
      if (bf) bf.reserved += handoff(s.step.putsInto).count;
    }
  };

  // ---- steps
  const startStep = (s: StepRT) => {
    s.status = "running";
    s.startedAt = now;
    record(s.part, "step-start", s.step.id);
    // a workpiece enters the machine when its load step starts
    const loaded = loadCount.get(s.step.id);
    if (loaded) {
      partsIn.push({ t: now, cycle: s.part, step: s.step.id, count: loaded, total: (partsIn[partsIn.length - 1]?.total ?? 0) + loaded });
      record(s.part, "part-in", s.step.id, partsIn[partsIn.length - 1]!.total);
    }
    moment(`step:${s.step.id}.started`, s.part);
    for (const call of s.calls) {
      if (call.cond) call.status = "wait";
      else request(s, call);
    }
  };

  const finishStep = (s: StepRT) => {
    s.status = "done";
    s.doneAt = now;
    doneIn[s.part]!++;
    while (lo < rt.length && doneIn[lo] === rt[lo]!.length) lo++;
    record(s.part, "step-done", s.step.id);
    if (s.step.putsInto) {
      const h = handoff(s.step.putsInto);
      const bf = buffers.get(h.buffer);
      if (bf) {
        bf.reserved -= h.count;
        setLevel(bf, bf.count + h.count, s.part);
      }
    }
    const count = partCount.get(s.step.id);
    if (count) {
      partsOut.push({ t: now, cycle: s.part, step: s.step.id, count, total: (partsOut[partsOut.length - 1]?.total ?? 0) + count });
      record(s.part, "part-out", s.step.id, partsOut[partsOut.length - 1]!.total);
    }
    moment(`step:${s.step.id}.done`, s.part);
  };

  /**
   * Built-in rule: one part at a time per step (a step finishes a cycle before it starts the next one). Otherwise
   * steps start only by their own "starts when" (and Start, for entry steps); the list order does not matter.
   */
  // Parts to look at in settle(): parts before lo are finished; a part after the last one with a started step
  // cannot start anything, because each of its steps waits for the same step of the part before it.
  const doneIn = rt.map((p) => p.filter((s) => s.status === "done").length);
  let lo = 0;
  while (lo < rt.length && doneIn[lo] === rt[lo]!.length) lo++;
  let hi = -1;
  const orderOk = (s: StepRT) => {
    return !(s.part > 0 && rt[s.part - 1]![s.index]!.status !== "done");
  };

  const settle = () => {
    let changed = true;
    let guard = 0;
    while (changed && !aborted) {
      changed = false;
      if (++guard > 100_000) {
        aborted = { status: "limit", message: `logic did not settle at ${fmt(now)} ms (a step may be starting and finishing endlessly)` };
        return;
      }
      for (let pi = lo; pi < rt.length && pi <= hi + 1; pi++) {
        for (const s of rt[pi]!) {
          if (s.status === "pending" && orderOk(s)) {
            const w = world(s.part, s.seq);
            if (s.readyAt === undefined && (!s.cond || evaluate(s.cond, w, "sequence"))) {
              s.readyAt = now;
              if (s.cond) s.waitedFor = unmet(s.cond, w);
            }
            if (!s.cond || evaluate(s.cond, w)) {
              // part handoff: a part to take and room to put
              const short = bufferShort(s);
              if (short) {
                if (!s.bufferWait) {
                  s.bufferWait = { ...short, from: now };
                  record(s.part, "moment", `${short.buffer}.${short.kind}`, s.step.id);
                }
                continue;
              }
              if (s.bufferWait) {
                seqWaits[s.seq]!.push({
                  kind: s.bufferWait.kind,
                  buffer: s.bufferWait.buffer,
                  step: s.step.id,
                  cycle: s.part,
                  from: s.bufferWait.from,
                  to: now,
                });
                s.bufferWait = undefined;
              }
              claimBuffers(s);
              s.status = "armed";
              if (s.part > hi) hi = s.part;
              changed = true;
              q.push(now + reactionMs, () => startStep(s));
            }
          } else if (s.status === "running") {
            const w = world(s.part, s.seq);
            for (const call of s.calls) {
              if (call.status === "wait" && evaluate(call.cond!, w)) {
                call.status = "idle";
                q.push(now + reactionMs, () => request(s, call));
                changed = true;
              }
            }
            const complete = s.step.completesWhen ? evaluate(s.step.completesWhen, w) : s.calls.every((c) => c.status === "done");
            if (complete) {
              if (s.step.completesWhen && now === s.startedAt && s.calls.some((c) => c.status !== "done")) {
                const w2 = `instant#${s.step.id}`;
                if (!warnings.has(w2)) {
                  const first = s.calls.find((c) => c.status !== "done")!;
                  warnings.set(
                    w2,
                    `Step "${nameOf(s.step.id)}" finished as soon as it started (cycle ${s.part + 1}): its "Complete when" ` +
                      `(${describeCondition(s.step.completesWhen, stepNamer(steps))}) was already true, so it did not wait for ` +
                      `${first.block}.${first.action}. To wait for the actions, leave "Complete when" empty, or wait for a moment such as ${first.block}.${first.action}.done.`,
                  );
                }
              }
              finishStep(s);
              changed = true;
            }
          }
        }
      }
      for (const b of blocks.values()) if (!b.owner && b.queue.length && startNext(b)) changed = true;
      if (rungBlocks.length && rungScan()) changed = true;
    }
  };

  // ---- rung-style drive: "IN when" and "reset when" on a device, like a timer on a ladder rung
  const rungBlocks = [...blocks.values()].filter((b) => b.m.def.drive && (b.inst.inWhen || b.inst.resetWhen));
  const rungStep = (b: BlockRT, part: number): StepRT => ({
    step: { id: `${b.m.id}.IN`, name: `${b.m.id} IN when`, actions: [] } as unknown as Step,
    index: -1,
    seq: blockSeq.get(b.m.id) ?? info.final,
    part,
    status: "running",
    waitedFor: [],
    calls: [],
  });
  const rungScan = () => {
    let changed = false;
    for (const b of rungBlocks) {
      // conditions about steps refer to the newest cycle of the subsystem that owns the device
      const seq = blockSeq.get(b.m.id) ?? info.final;
      const part = currentCycle(seq);
      const w = world(part, seq);
      const drive = b.m.def.drive!;
      if (b.inst.resetWhen) {
        const r = evaluate(b.inst.resetWhen, w);
        if (r && !b.rungReset && drive.reset) {
          const act = b.m.def.actions.find((a) => a.id === drive.reset)!;
          q.push(now + reactionMs, () => actNow(b, act, part));
          changed = true;
        }
        b.rungReset = r;
      }
      if (b.inst.inWhen) {
        const v = evaluate(b.inst.inWhen, w) && !b.rungReset;
        if (v && !b.rungIn) {
          const step = rungStep(b, part);
          const call: Call = { index: 0, block: b.m.id, action: drive.run, status: "idle" };
          step.calls.push(call);
          q.push(now + reactionMs, () => {
            if (b.rungIn) request(step, call);
          });
          changed = true;
        } else if (!v && b.rungIn) {
          const act = b.m.def.actions.find((a) => a.id === drive.stop)!;
          q.push(now + reactionMs, () => {
            // drop any start still waiting for the device, then stop
            b.queue = b.queue.filter((x) => x.step.index >= 0 || x.call.action !== drive.run);
            actNow(b, act, part);
          });
          changed = true;
        }
        b.rungIn = v;
      }
    }
    return changed;
  };

  // ---- rules: "never" conditions, checked after every change
  const violations: RuleViolation[] = [];
  const ruleActive = project.rules.map(() => false);
  const blocksIn = (c: Condition, seen = new Set<string>(), out = new Set<string>()) => {
    forEachLeaf(c, (leaf) => {
      if ("signal" in leaf && !seen.has(leaf.signal)) {
        seen.add(leaf.signal);
        blocksIn(project.signals[leaf.signal]!, seen, out);
      } else if ("block" in leaf) {
        out.add(leaf.block);
        if ("distance" in leaf) out.add(leaf.distance.to);
      }
    });
    return out;
  };
  const checkRules = () => {
    project.rules.forEach((rule, i) => {
      const active = evaluate(rule.never, world(0));
      if (active && !ruleActive[i]) {
        const detail = [...blocksIn(rule.never)]
          .map((id) => {
            const b = blocks.get(id)!;
            const where = b.m.def.axis ? ` at ${fmt(b.motion ? positionAt(b.motion, now) : b.pos)} mm` : "";
            const by = b.stateBy ? ` (cycle ${b.stateBy.part + 1}, step "${nameOf(b.stateBy.step)}")` : "";
            return `${id} ${b.state}${where}${by}`;
          })
          .join(", ");
        violations.push({ rule: rule.name, t: now, detail });
      }
      ruleActive[i] = active;
    });
  };

  // ---- main loop
  let events = 0;
  settle();
  checkRules();
  while (q.size && !aborted) {
    now = q.peekTime()!;
    if (now > maxTime) {
      aborted = { status: "limit", message: `stopped at the time limit (${fmt(maxTime)} ms)` };
      break;
    }
    while (q.size && q.peekTime() === now && !aborted) {
      q.pop().fn();
      if (++events > maxEvents) aborted = { status: "limit", message: "stopped at the event limit" };
    }
    settle();
    checkRules();
  }

  const allDone = rt.every((p) => p.every((s) => s.status === "done"));
  const result: SimRun = {
    mode: model.mode,
    status: aborted ? aborted.status : allDone ? "ok" : "stuck",
    message: aborted?.message,
    violations,
    warnings: [...warnings.entries()].map(([key, text]) => ({ key, text })),
    endTime: now,
    cycles: seqCycles[info.final]!,
    cycleDone: rt.slice(0, seqCycles[info.final]).map((p) => {
      const finalSteps = info.partSteps.filter((x) => info.seqOfStep[x.index] === info.final);
      const ends = finalSteps.length ? finalSteps.map((x) => p[x.index]!.doneAt) : [p[stepIndex.get(info.cycleCompleteStep)!]!.doneAt];
      return ends.some((t) => t === undefined) ? undefined : Math.max(...(ends as number[]));
    }),
    cycleStart: rt.slice(0, seqCycles[info.final]).map((p) => p[info.sequences[info.final]!.indices[0]!]!.startedAt),
    partsOut,
    partsIn,
    steps: rt.flatMap((p) =>
      p
        .filter((s) => !s.extra)
        .map((s) => ({
          ...(multi ? { subsystem: info.sequences[s.seq]!.id } : {}),
          step: s.step.id,
          name: s.step.id,
          part: s.part,
          readyAt: s.readyAt,
          startedAt: s.startedAt,
          doneAt: s.doneAt,
          waitMs: s.readyAt !== undefined && s.startedAt !== undefined ? Math.max(0, s.startedAt - s.readyAt - reactionMs) : 0,
          waitedFor: s.waitedFor,
        })),
    ),
    actions,
    trace,
    moves,
    subsystems: multi
      ? info.sequences.map((sq, k) => ({
          id: sq.id,
          name: sq.name,
          cycles: seqCycles[k]!,
          partsPerCycle: sq.partsPerCycle,
          cycleStart: rt.slice(0, seqCycles[k]).map((p) => p[sq.indices[0]!]!.startedAt),
          cycleDone: rt.slice(0, seqCycles[k]).map((p) => p[stepIndex.get(sq.cycleCompleteStep)!]!.doneAt),
          waits: [
            ...seqWaits[k]!,
            ...rt.flatMap((p) =>
              p
                .filter((x) => x.seq === k && x.bufferWait)
                .map((x) => ({
                  kind: x.bufferWait!.kind,
                  buffer: x.bufferWait!.buffer,
                  step: x.step.id,
                  cycle: x.part,
                  from: x.bufferWait!.from,
                })),
            ),
          ].sort((a, b) => a.from - b.from),
        }))
      : [],
    buffers: [...buffers.values()].map((bf) => ({
      id: bf.def.id,
      name: bf.def.name ?? bf.def.id,
      capacity: bf.def.capacity,
      levels: bf.levels,
    })),
  };
  if (result.status === "stuck") {
    result.stuck = explainStuck();
    // a wait on a device whose action was stopped or reset part-way: say so
    for (const rec of actions) {
      if (!rec.stopped) continue;
      if (!result.stuck.lines.some((l) => l.includes(`${rec.block} `) || l.includes(`${rec.block}.`))) continue;
      const line = `Note: ${rec.block}.${rec.action} was ${rec.stopped === "stop" ? "stopped" : "reset"} part-way at ${fmt(rec.doneAt)} ms (cycle ${rec.part + 1}), so it did not finish and its done did not come on.`;
      if (!result.stuck.lines.includes(line)) result.stuck.lines.push(line);
    }
    result.message = `The cycle got stuck at ${fmt(now)} ms: nothing else can happen, but not every cycle is finished.`;
  }
  return result;

  function explainStuck(): StuckReport {
    const lines: string[] = [];
    for (const partSteps of rt) {
      for (const s of partSteps) {
        if (s.extra) continue;
        const where = multi ? `${info.sequences[s.seq]!.name}: ` : "";
        const label = `${where}Cycle ${s.part + 1}, step "${nameOf(s.step.id)}"`;
        if (s.status === "pending" && orderOk(s) && s.bufferWait) {
          const h = handoff((s.bufferWait.kind === "starved" ? s.step.takesFrom : s.step.putsInto)!);
          const bf = buffers.get(h.buffer)!;
          const bn = bf.def.name ?? h.buffer;
          lines.push(
            s.bufferWait.kind === "starved"
              ? `${label} cannot start: waiting for ${h.count > 1 ? `${h.count} parts` : "a part"} in buffer ${bn} (it holds ${bf.count})`
              : `${label} cannot start: waiting for room in buffer ${bn} (${bf.count} of ${bf.def.capacity} full)`,
          );
        } else if (s.status === "pending" && orderOk(s) && s.cond) {
          lines.push(`${label} cannot start. Waiting for: ${unmet(s.cond, world(s.part, s.seq)).join("; ")}`);
        } else if (s.status === "running") {
          const w = world(s.part, s.seq);
          for (const call of s.calls) {
            if (call.status === "wait")
              lines.push(`${label}: ${call.block}.${call.action} waiting for: ${unmet(call.cond!, w).join("; ")}`);
            if (call.status === "queued" && call.heldSince !== undefined) {
              lines.push(`${label}: ${call.block}.${call.action} held by interlock: ${call.heldBy}`);
            } else if (call.status === "queued") {
              const owner = blocks.get(call.block)!.owner;
              lines.push(
                `${label}: ${call.block}.${call.action} waiting for ${call.block}` +
                  (owner ? `, busy with ${owner.call.action} for cycle ${owner.step.part + 1}` : ""),
              );
            }
          }
          if (s.step.completesWhen && s.calls.every((c) => c.status === "done")) {
            lines.push(`${label} cannot complete. Waiting for: ${unmet(s.step.completesWhen, w).join("; ")}`);
          }
        }
      }
      if (lines.length >= 8) break;
    }
    return { at: now, lines };
  }
}

function mentionsStep(c: Condition, pick: (id: string) => boolean): boolean {
  let found = false;
  forEachLeaf(c, (leaf) => {
    if ("step" in leaf && leaf.part !== "previous" && pick(leaf.step)) found = true;
    if ("afterStep" in leaf && leaf.part !== "previous" && pick(leaf.afterStep)) found = true;
  });
  return found;
}

export const fmt = (ms: number) => (Math.round(ms * 10) / 10).toString();
