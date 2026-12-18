import type { Action, At } from "../schema/block.js";
import { type Condition, forEachLeaf, inRange } from "../schema/condition.js";
import type { Step } from "../schema/project.js";
import type { RangeInput } from "../schema/time.js";
import { callTarget } from "../validateProject.js";
import { type ConditionWorld, type StepStatus, evaluate, unmet } from "./conditions.js";
import { type MachineModel, type BlockModel, pick } from "./model.js";
import { type MoveProfile, planMove, positionAt, timeAtPosition } from "./motion.js";
import { cycleInfo, effectiveStart } from "./cycle.js";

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
  kind: "step-start" | "step-done" | "action-start" | "action-done" | "state" | "io" | "moment" | "part-out" | "part-in";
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
}

interface StepRT {
  step: Step;
  index: number;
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
}

export function simulate(model: MachineModel, options: SimulateOptions = {}): SimRun {
  const project = model.project;
  const steps = project.steps;
  const info = cycleInfo(project);
  const nParts = options.cycles ?? info.cyclesToRun;
  const maxTime = options.maxTimeMs ?? 24 * 3600 * 1000;
  const maxEvents = options.maxEvents ?? 2_000_000;
  const partCount = new Map(info.partSteps.map((p) => [p.id, p.count]));
  const loadCount = new Map(info.loadSteps.map((p) => [p.id, p.count]));
  const partsOut: PartOut[] = [];
  const partsIn: PartOut[] = [];
  /** Steps as the person named them, for every message. */
  const nameIndex = new Map(steps.map((x, i) => [x.id, i]));
  const nameOf = (id: string) => steps[nameIndex.get(id) ?? -1]?.name ?? id;
  const reactionMs = model.inputDelayMs + model.scanMs;

  const q = new EventQueue();
  const trace: TraceEvent[] = [];
  const actions: ActionRecord[] = [];
  const moments = new Map<string, number>();
  let now = 0;
  const warnings = new Map<string, string>();
  let aborted: { status: SimRun["status"]; message: string } | undefined;

  // ---- runtime state
  const blocks = new Map<string, BlockRT>();
  for (const m of model.blocks.values()) {
    const inst = project.blocks.find((b) => b.id === m.id)!;
    blocks.set(m.id, { m, state: m.initialState, pos: m.startPosition, commanded: m.startPosition, queue: [], io: new Map(), interlocks: inst.interlocks });
  }
  const stepIndex = new Map(steps.map((s, i) => [s.id, i]));
  const rt: StepRT[][] = [];
  for (let part = 0; part < nParts; part++) {
    rt.push(
      steps.map((step, index) => ({
        step,
        index,
        part,
        status: "pending" as StepStatus,
        cond: effectiveStart(project, index, info),
        waitedFor: [],
        calls: step.actions.map((call, ci) => {
          const { block, action, to } = callTarget(call);
          return {
            index: ci,
            block,
            action,
            to,
            cond: typeof call === "string" ? undefined : call.startWhen,
            status: "idle" as const,
          };
        }),
      })),
    );
  }

  // ---- which delays and position thresholds the conditions use (for wake-ups)
  const delaysByMoment = new Map<string, Set<number>>();
  const thresholdsByBlock = new Map<string, Set<number>>();
  const delayMs = (c: { delay?: unknown }) => (c.delay === undefined ? 0 : pick(c.delay as RangeInput, "time", model.mode));
  const noteCondition = (c: Condition | undefined, seen = new Set<string>()) => {
    if (!c) return;
    forEachLeaf(c, (leaf) => {
      if ("signal" in leaf) {
        if (!seen.has(leaf.signal)) {
          seen.add(leaf.signal);
          noteCondition(project.signals[leaf.signal], seen);
        }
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

  const wake = (t: number) => q.push(t, () => {});

  const world = (part: number): ConditionWorld => ({
    now,
    part,
    blockState: (id) => blocks.get(id)!.state,
    blockPosition: (id) => {
      const b = blocks.get(id)!;
      return b.motion ? positionAt(b.motion, now) : b.pos;
    },
    blockCommanded: (id) => blocks.get(id)!.commanded,
    stepStatus: (id, p) => (p < 0 ? "none" : rt[p]![stepIndex.get(id)!]!.status),
    momentTime: (key, p) => moments.get(`${key}#${p}`),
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
    });
    b.owner = undefined;
    startNext(b);
  };

  const runAction = (b: BlockRT, step: StepRT, call: Call) => {
    const action = b.m.def.actions.find((a) => a.id === call.action)!;
    const part = step.part;
    const target = call.to === undefined ? undefined : typeof call.to === "number" ? call.to : b.m.positions[call.to]!;
    call.status = "running";
    call.startedAt = now;
    record(part, "action-start", `${b.m.id}.${action.id}`, target);
    const key = `${b.m.id}.${action.id}`;
    if (target !== undefined && b.m.def.axis && target !== b.commanded) {
      b.commanded = target;
      record(part, "state", `${b.m.id}.commanded`, target);
    }
    moment(`${key}.started`, part);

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
      for (const e of action.events) moment(`${key}.${e.id}`, part);
      moment(`${key}.done`, part);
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

    const t0 = now;
    const phaseTimes = new Map<string, [number, number]>();
    let t = t0;
    let move: { profile: MoveProfile; phaseStart: number } | undefined;
    for (const phase of action.phases) {
      let dur: number;
      if ("duration" in phase) dur = typeof phase.duration === "number" ? phase.duration : b.m.num[phase.duration]!;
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
      q.push(phaseStart, () => {
        b.motion = profile;
        for (const x of thresholdsByBlock.get(b.m.id) ?? []) {
          const tc = timeAtPosition(profile, x);
          if (tc !== undefined) wake(tc + 1e-6);
        }
      });
      q.push(phaseStart + profile.durationMs, () => {
        b.motion = undefined;
        b.pos = profile.to;
        record(part, "state", `${b.m.id}.position`, profile.to);
      });
    }
    for (const e of action.events) {
      q.push(atTime(e.at, action, t0, phaseTimes, tEnd, b), () => moment(`${key}.${e.id}`, part));
    }
    for (const s of action.io) {
      q.push(atTime(s.at, action, t0, phaseTimes, tEnd, b), () => {
        b.io.set(s.io, s.value);
        record(part, "io", `${b.m.id}.${s.io}`, s.value);
      });
    }
    q.push(tEnd, () => {
      if (action.endState) setState(b, action.endState, part);
      else if (action.during) setState(b, stateBefore, part);
      moment(`${key}.done`, part);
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
      const w = world(0);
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

  const request = (step: StepRT, call: Call) => {
    const b = blocks.get(call.block)!;
    call.status = "queued";
    call.requestedAt = now;
    b.queue.push({ step, call });
    startNext(b);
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
    record(s.part, "step-done", s.step.id);
    const count = partCount.get(s.step.id);
    if (count) {
      partsOut.push({ t: now, cycle: s.part, step: s.step.id, count, total: (partsOut[partsOut.length - 1]?.total ?? 0) + count });
      record(s.part, "part-out", s.step.id, partsOut[partsOut.length - 1]!.total);
    }
    moment(`step:${s.step.id}.done`, s.part);
  };

  /** Built-in order rules: one part at a time per step; never start before the step above has started. */
  const orderOk = (s: StepRT) => {
    if (s.part > 0 && rt[s.part - 1]![s.index]!.status !== "done") return false;
    if (s.index > 0) {
      const above = rt[s.part]![s.index - 1]!.status;
      if (above === "pending" || above === "armed") return false;
    }
    return true;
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
      for (const partSteps of rt) {
        for (const s of partSteps) {
          if (s.status === "pending" && orderOk(s)) {
            const w = world(s.part);
            if (s.readyAt === undefined && (!s.cond || evaluate(s.cond, w, "sequence"))) {
              s.readyAt = now;
              if (s.cond) s.waitedFor = unmet(s.cond, w);
            }
            if (!s.cond || evaluate(s.cond, w)) {
              s.status = "armed";
              changed = true;
              q.push(now + reactionMs, () => startStep(s));
            }
          } else if (s.status === "running") {
            const w = world(s.part);
            for (const call of s.calls) {
              if (call.status === "wait" && evaluate(call.cond!, w)) {
                call.status = "idle";
                q.push(now + reactionMs, () => request(s, call));
                changed = true;
              }
            }
            const complete = s.step.completesWhen
              ? evaluate(s.step.completesWhen, w)
              : s.calls.every((c) => c.status === "done");
            if (complete) {
              finishStep(s);
              changed = true;
            }
          }
        }
      }
      for (const b of blocks.values()) if (!b.owner && b.queue.length && startNext(b)) changed = true;
    }
  };

  // ---- rules: "never" conditions, checked after every change
  const violations: RuleViolation[] = [];
  const ruleActive = project.rules.map(() => false);
  const blocksIn = (c: Condition, seen = new Set<string>(), out = new Set<string>()) => {
    forEachLeaf(c, (leaf) => {
      if ("signal" in leaf && !seen.has(leaf.signal)) {
        seen.add(leaf.signal);
        blocksIn(project.signals[leaf.signal]!, seen, out);
      } else if ("block" in leaf) out.add(leaf.block);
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
    cycles: nParts,
    cycleDone: rt.map((p) => {
      const ends = info.partSteps.length ? info.partSteps.map((x) => p[x.index]!.doneAt) : [p[stepIndex.get(info.cycleCompleteStep)!]!.doneAt];
      return ends.some((t) => t === undefined) ? undefined : Math.max(...(ends as number[]));
    }),
    cycleStart: rt.map((p) => p[0]!.startedAt),
    partsOut,
    partsIn,
    steps: rt.flatMap((p) =>
      p.map((s) => ({
        step: s.step.id,
        name: s.step.name ?? s.step.id,
        part: s.part,
        readyAt: s.readyAt,
        startedAt: s.startedAt,
        doneAt: s.doneAt,
        waitMs:
          s.readyAt !== undefined && s.startedAt !== undefined ? Math.max(0, s.startedAt - s.readyAt - reactionMs) : 0,
        waitedFor: s.waitedFor,
      })),
    ),
    actions,
    trace,
  };
  if (result.status === "stuck") {
    result.stuck = explainStuck();
    result.message = `The cycle got stuck at ${fmt(now)} ms: nothing else can happen, but not every cycle is finished.`;
  }
  return result;

  function explainStuck(): StuckReport {
    const lines: string[] = [];
    for (const partSteps of rt) {
      for (const s of partSteps) {
        const label = `Cycle ${s.part + 1}, step "${nameOf(s.step.id)}"`;
        if (s.status === "pending" && orderOk(s) && s.cond) {
          lines.push(`${label} cannot start. Waiting for: ${unmet(s.cond, world(s.part)).join("; ")}`);
        } else if (s.status === "pending" && s.index > 0 && (s.part === 0 || rt[s.part - 1]![s.index]!.status === "done")) {
          const above = partSteps[s.index - 1]!;
          const waitsOnStuckStep =
            s.step.startWhen !== undefined && mentionsStep(s.step.startWhen, (id) => partSteps[stepIndex.get(id)!]!.status === "pending");
          if (above.status === "pending" && orderOk(above) && waitsOnStuckStep) {
            const own = s.cond ? unmet(s.cond, world(s.part)) : [];
            lines.push(
              `${label} cannot start before "${above.step.name ?? above.step.id}" starts (steps start in list order)` +
                (own.length ? `; it also waits for: ${own.join("; ")}` : ""),
            );
          }
        } else if (s.status === "running") {
          const w = world(s.part);
          for (const call of s.calls) {
            if (call.status === "wait") lines.push(`${label}: ${call.block}.${call.action} waiting for: ${unmet(call.cond!, w).join("; ")}`);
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
