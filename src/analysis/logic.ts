import type { Action, BlockDefinition } from "../schema/block.js";
import { type Condition, blocksOfLeaf, describeCondition, forEachLeaf, inRange, positionRange, stepNamer } from "../schema/condition.js";
import { type ProjectFile, handoff } from "../schema/project.js";
import type { BlockLibrary } from "../load.js";
import { callTarget, definitionFor } from "../validateProject.js";
import { cycleInfo, effectiveStart } from "../engine/cycle.js";

/**
 * Logic checks that run before any simulation, from the project file alone.
 *
 * The idea: for each step, work out what must already have happened when its turn comes
 * (the steps it is guaranteed to follow), and so what state each device is in at that point.
 * Anything the step (or an interlock on its actions) still needs must then be produced by some
 * other step. If no step can produce it, the step can never start. If every step that could
 * produce it is itself waiting for this step, the machine deadlocks.
 *
 * Approximations (kept on the safe side, see docs/logic-checks.md):
 * - Only conditions joined by "all" are followed; "any" / "not" branches are not used to find waits.
 * - The part ahead is assumed to have finished all its steps (steady running).
 */

export type FindingKind =
  | "deadlock"
  | "never-starts"
  | "held-forever"
  | "never-true"
  | "unprotected-rule"
  | "may-fault"
  | "unused"
  | "cycles-overlap"
  | "part-markers";

export interface Finding {
  severity: "error" | "warning";
  kind: FindingKind;
  title: string;
  /** The explanation, one reason per line. */
  lines: string[];
}

type Leaf = Exclude<Condition, { all: Condition[] } | { any: Condition[] } | { not: Condition } | { signal: string }>;

interface CallInfo {
  block: string;
  def: BlockDefinition;
  action: Action;
  target?: number;
}

interface StepInfo {
  index: number;
  id: string;
  name: string;
  cond?: Condition;
  calls: CallInfo[];
  /** step index -> why this step waits for it to be done */
  doneDeps: Map<number, string>;
  /** step index -> why this step waits for it to have started */
  startedDeps: Map<number, string>;
}

interface DeviceState {
  state: string;
  pos: number;
}

/**
 * Machines with subsystems: each subsystem is checked as a sequence of its own (devices of other subsystems and
 * conditions about their steps change by themselves, so they are left to the simulation), then the machine as a
 * whole (rules, unused devices, buffer loops).
 */
export function checkLogic(project: ProjectFile, library: BlockLibrary): Finding[] {
  if (!project.subsystems?.length) return checkPart(project, library, "all", new Set());
  const info = cycleInfo(project);
  const owner = new Map<string, number>();
  for (const b of project.blocks) {
    const k = b.subsystem ? info.sequences.findIndex((q) => q.id === b.subsystem) : -1;
    if (k >= 0) owner.set(b.id, k);
  }
  project.steps.forEach((st, i) => {
    for (const c of st.actions) {
      const b = callTarget(c).block;
      if (!owner.has(b)) owner.set(b, info.seqOfStep[i]!);
    }
  });
  const out: Finding[] = [];
  info.sequences.forEach((sq, k) => {
    const sub: ProjectFile = {
      ...project,
      subsystems: [],
      buffers: [],
      steps: sq.indices.map((i) => {
        const { subsystem: _s, ...rest } = project.steps[i]!;
        return rest;
      }),
      simulation: { ...project.simulation, nextCycleStarts: sq.nextCycleStarts, cycleCompleteStep: sq.cycleCompleteStep },
    };
    const external = new Set([...owner].filter(([, o]) => o !== k).map(([b]) => b));
    for (const f of checkPart(sub, library, "sequence", external)) out.push({ ...f, title: `${sq.name}: ${f.title}` });
  });
  out.push(...checkPart(project, library, "machine", new Set()));

  // ---- buffer loops (pallets or carriers going round): nothing can start if no buffer in the loop starts with parts
  const producers = new Map<string, Set<number>>();
  const consumers = new Map<string, Set<number>>();
  project.steps.forEach((st, i) => {
    const k = info.seqOfStep[i]!;
    if (st.putsInto) producers.set(handoff(st.putsInto).buffer, (producers.get(handoff(st.putsInto).buffer) ?? new Set()).add(k));
    if (st.takesFrom) consumers.set(handoff(st.takesFrom).buffer, (consumers.get(handoff(st.takesFrom).buffer) ?? new Set()).add(k));
  });
  // edge: subsystem -> (buffer it takes from, a subsystem that fills it)
  const edges = (k: number) =>
    [...consumers].filter(([, set]) => set.has(k)).flatMap(([buf]) => [...(producers.get(buf) ?? [])].map((p) => ({ buf, to: p })));
  // A subsystem in a loop is not stuck if it can fill the buffer it hands on before it takes from the one it is
  // given (a rail handler that drops a new rail in the fixture, then picks up the welded one).
  const ids = new Map(project.steps.map((s, i) => [s.id, i]));
  const before = (i: number): Set<number> => {
    const seen = new Set<number>();
    const walkCond = (c: unknown): void => {
      if (!c || typeof c !== "object") return;
      if (Array.isArray(c)) return c.forEach(walkCond);
      const o = c as Record<string, unknown>;
      if (o.part === "previous") return;
      for (const key of ["step", "afterStep"]) {
        const j = typeof o[key] === "string" ? ids.get(o[key] as string) : undefined;
        if (j !== undefined && !seen.has(j) && info.seqOfStep[j] === info.seqOfStep[i])
          (seen.add(j), walkCond(effectiveStart(project, j, info)));
      }
      for (const v of Object.values(o)) walkCond(v);
    };
    walkCond(effectiveStart(project, i, info));
    return seen;
  };
  const fillsFirst = (k: number, fills: string, takes: string) =>
    project.steps.some(
      (st, i) =>
        info.seqOfStep[i] === k &&
        st.putsInto &&
        handoff(st.putsInto).buffer === fills &&
        ![...before(i), i].some((j) => project.steps[j]!.takesFrom && handoff(project.steps[j]!.takesFrom!).buffer === takes),
    );
  const seenLoops = new Set<string>();
  const walk = (start: number, at: number, path: { sub: number; buf: string }[]) => {
    for (const e of edges(at)) {
      // a subsystem that fills a buffer and empties it itself is not waiting for anyone
      if (e.to === at) continue;
      const next = [...path, { sub: at, buf: e.buf }];
      if (e.to === start) {
        const key = [...next.map((x) => x.buf)].sort().join(",");
        if (seenLoops.has(key)) continue;
        seenLoops.add(key);
        const empty = next.every((x) => (project.buffers.find((b) => b.id === x.buf)?.initial ?? 0) === 0);
        // next[j].sub takes from next[j].buf; it fills next[j-1].buf
        const canStart = next.some((x, j) => fillsFirst(x.sub, next[(j - 1 + next.length) % next.length]!.buf, x.buf));
        if (empty && !canStart) {
          out.push({
            severity: "error",
            kind: "deadlock",
            title: `Deadlock between subsystems: ${next.map((x) => info.sequences[x.sub]!.name).join(", ")} wait for each other's parts`,
            lines: [
              ...next.map(
                (x, j) =>
                  `${info.sequences[x.sub]!.name} takes parts from ${x.buf}, which only ${info.sequences[next[(j + 1) % next.length]!.sub]!.name} fills`,
              ),
              `No buffer in this loop starts with parts, so none of them can start. Give one buffer its starting parts (for example the pallets or carriers in the loop).`,
            ],
          });
        }
      } else if (!path.some((x) => x.sub === e.to) && e.to !== at) walk(start, e.to, next);
    }
  };
  info.sequences.forEach((_, k) => walk(k, k, []));
  return out;
}

function checkPart(project: ProjectFile, library: BlockLibrary, mode: "all" | "sequence" | "machine", external: Set<string>): Finding[] {
  const findings: Finding[] = [];
  const signals = project.signals;
  const defs = new Map<string, BlockDefinition>();
  for (const b of project.blocks) {
    const d = definitionFor(library, b.type);
    if (d) defs.set(b.id, d);
  }
  const inst = new Map(project.blocks.map((b) => [b.id, b]));
  const info = cycleInfo(project);
  const names = stepNamer(project.steps);
  const positionsOf = (block: string) => inst.get(block)?.positions ?? {};
  const rungDriven = new Set([...project.blocks.filter((b) => b.inWhen || b.resetWhen).map((b) => b.id), ...external]);

  /** Leaves joined by "all" (signals expanded). */
  const allLeaves = (c: Condition | undefined, seen = new Set<string>()): Leaf[] => {
    if (!c) return [];
    if ("all" in c) return c.all.flatMap((x) => allLeaves(x, seen));
    if ("any" in c || "not" in c) return [];
    if ("signal" in c) {
      if (seen.has(c.signal) || !(c.signal in signals)) return [];
      seen.add(c.signal);
      return allLeaves(signals[c.signal], seen);
    }
    // devices driven by "IN when" change by themselves; this check cannot follow them
    if ("block" in c && rungDriven.has(c.block)) return [];
    // the distance between two moving axes is left to the simulation
    if ("distance" in c) return [];
    return [c];
  };

  // ---- steps, their calls and the steps they must wait for
  const stepIndex = new Map(project.steps.map((s, i) => [s.id, i]));
  const steps: StepInfo[] = project.steps.map((s, index) => ({
    index,
    id: s.id,
    name: s.id,
    cond: effectiveStart(project, index, info),
    calls: s.actions.flatMap((call) => {
      const { block, action, to } = callTarget(call);
      const def = defs.get(block);
      const a = def?.actions.find((x) => x.id === action);
      if (!def || !a) return [];
      const target = to === undefined ? undefined : typeof to === "number" ? to : positionsOf(block)[to];
      return [{ block, def, action: a, target }];
    }),
    doneDeps: new Map(),
    startedDeps: new Map(),
  }));
  const label = (i: number) => `"${steps[i]!.name}"`;
  const callersOf = (block: string, action: string) =>
    steps.filter((s) => s.calls.some((c) => c.block === block && c.action.id === action)).map((s) => s.index);

  for (const s of steps) {
    for (const leaf of allLeaves(s.cond)) {
      if ("step" in leaf && leaf.part !== "previous") {
        const p = stepIndex.get(leaf.step);
        if (p === undefined) continue;
        if (leaf.is === "done") s.doneDeps.set(p, `${label(s.index)} waits for ${label(p)} to be done`);
        else if (leaf.is === "started" || leaf.is === "running") s.startedDeps.set(p, `${label(s.index)} waits for ${label(p)} to start`);
      } else if ("afterStep" in leaf && leaf.part !== "previous") {
        const p = stepIndex.get(leaf.afterStep);
        if (p === undefined) continue;
        if (leaf.event === "done") s.doneDeps.set(p, `${label(s.index)} waits for ${label(p)} to be done`);
        else s.startedDeps.set(p, `${label(s.index)} waits for ${label(p)} to start`);
      } else if ("after" in leaf && leaf.part !== "previous") {
        const [block, action, moment] = leaf.after.split(".") as [string, string, string];
        const callers = callersOf(block, action).filter((i) => i !== s.index);
        if (callers.length !== 1) continue;
        const p = callers[0]!;
        const why = `${label(s.index)} waits for ${leaf.after} (in ${label(p)})`;
        if (moment === "done") s.doneDeps.set(p, why);
        else s.startedDeps.set(p, why);
      }
    }
  }

  /** must-wait graph: i -> p means step i cannot start until p has started (or is done) */
  const mustEdges = (i: number) => [...steps[i]!.doneDeps.entries(), ...steps[i]!.startedDeps.entries()];

  /** Steps guaranteed done when step i starts (same part). */
  const donePredsMemo = new Map<number, Set<number>>();
  const visiting = new Set<number>();
  const donePreds = (i: number): Set<number> => {
    const memo = donePredsMemo.get(i);
    if (memo) return memo;
    if (visiting.has(i)) return new Set();
    visiting.add(i);
    const out = new Set<number>();
    for (const p of steps[i]!.doneDeps.keys()) {
      out.add(p);
      for (const q of donePreds(p)) out.add(q);
    }
    for (const p of steps[i]!.startedDeps.keys()) for (const q of donePreds(p)) out.add(q);
    visiting.delete(i);
    out.delete(i);
    donePredsMemo.set(i, out);
    return out;
  };

  /** Shortest must-wait path from a to b: the reasons and the steps passed, or undefined. */
  const mustPathNodes = (a: number, b: number): { reasons: string[]; nodes: number[] } | undefined => {
    const prev = new Map<number, [number, string]>();
    const queue = [a];
    const seen = new Set([a]);
    while (queue.length) {
      const x = queue.shift()!;
      for (const [p, why] of mustEdges(x)) {
        if (seen.has(p)) continue;
        seen.add(p);
        prev.set(p, [x, why]);
        if (p === b) {
          const reasons: string[] = [];
          const nodes: number[] = [b];
          let cur = b;
          while (cur !== a) {
            const [from, w] = prev.get(cur)!;
            reasons.unshift(w);
            nodes.unshift(from);
            cur = from;
          }
          return { reasons, nodes };
        }
        queue.push(p);
      }
    }
    return undefined;
  };
  const mustPath = (a: number, b: number) => mustPathNodes(a, b)?.reasons;

  if (mode !== "machine") {
    // ---- 0a. part markers that make "time to produce" meaningless
    for (const s of project.steps) {
      if (s.partLoaded && s.partComplete && !s.actions.length && !s.completesWhen) {
        findings.push({
          severity: "warning",
          kind: "part-markers",
          title: `Step ${s.id} is both Part loaded and Part complete, and does nothing`,
          lines: [
            "A part enters and leaves the machine at the same moment, so the time to produce each part is 0 s and parts out are counted at the wrong time.",
            "Tick Part loaded on the step where the part comes in and Part complete on the step where it leaves; delete this step if it is the empty first step of a new machine.",
          ],
        });
      }
    }
    // ---- 0b. the cycle complete before its part is (the next cycle may start with the part still in the machine)
    const seq = info.sequences[0];
    if (seq && seq.nextCycleStarts === "afterCycle") {
      const cc = stepIndex.get(seq.cycleCompleteStep);
      for (const s of project.steps) {
        const pc = stepIndex.get(s.id)!;
        if (!s.partComplete || cc === undefined || pc === cc || donePreds(cc).has(pc)) continue;
        if (!s.actions.length && !s.completesWhen && s.partLoaded) continue; // reported above
        findings.push({
          severity: "warning",
          kind: "part-markers",
          title: `The cycle can be complete before its part: ${seq.cycleCompleteStep} does not wait for ${s.id}`,
          lines: [
            `The next cycle starts when ${seq.cycleCompleteStep} is done (Repeat is drawn from it). Nothing makes ${seq.cycleCompleteStep} wait for ${s.id} (Part complete), so a new cycle can start while this part is still in the machine.`,
            `Set "Cycle complete after" to ${s.id} or a step after it (${project.subsystems.length ? "the subsystem's settings" : "Machine settings"}). If it is left empty, the last step in the list is used.`,
          ],
        });
      }
    }

    // ---- 0. the next cycle starting while this one still uses the same devices
    {
      // previous-cycle steps certainly finished when the next cycle's first step starts
      const finished = new Set<number>([0]);
      const first = steps[0]!;
      for (const leaf of allLeaves(first.cond)) {
        const ref =
          "step" in leaf
            ? { id: leaf.step, done: leaf.is === "done" }
            : "afterStep" in leaf
              ? { id: leaf.afterStep, done: leaf.event === "done" }
              : undefined;
        if (!ref || !("part" in leaf) || leaf.part !== "previous") continue;
        const p = stepIndex.get(ref.id);
        if (p === undefined) continue;
        if (ref.done) finished.add(p);
        for (const q of donePreds(p)) finished.add(q);
      }
      const firstDevices = new Set(first.calls.map((c) => c.block));
      const clashes = new Map<string, number[]>();
      for (const s of steps) {
        if (finished.has(s.index)) continue;
        for (const c of s.calls) {
          if (!firstDevices.has(c.block)) continue;
          const list = clashes.get(c.block) ?? [];
          if (!list.includes(s.index)) list.push(s.index);
          clashes.set(c.block, list);
        }
      }
      if (clashes.size) {
        const devices = [...clashes.keys()];
        const later = [...new Set([...clashes.values()].flat())].sort((a, b) => a - b);
        findings.push({
          severity: "warning",
          kind: "cycles-overlap",
          title: `Cycles overlap on ${devices.join(", ")}`,
          lines: [
            `The next cycle's ${label(0)} can start while this cycle's ${later.map(label).join(", ")} may still have to run.`,
            `${later.length > 1 ? "They" : "It"} and ${label(0)} both use ${devices.join(", ")}, so one cycle's commands can be used up by the other.`,
            info.nextCycleStarts === "free"
              ? `If only one part is in the machine at a time, set Start to "one cycle at a time". Otherwise make ${label(0)} wait for the previous cycle's ${label(later[later.length - 1]!)}.`
              : `Make ${label(0)} wait for the previous cycle's ${label(later[later.length - 1]!)}, or choose a later cycle-complete step.`,
          ],
        });
      }
    }

    // ---- 1. steps waiting for each other in a loop
    const reported = new Set<string>();
    for (const s of steps) {
      for (const [p, why] of mustEdges(s.index)) {
        const back = p === s.index ? { reasons: [], nodes: [p] } : mustPathNodes(p, s.index);
        if (!back) continue;
        const members = [...new Set([s.index, ...back.nodes])].sort((a, b) => a - b);
        const key = members.join(",");
        if (reported.has(key)) continue;
        reported.add(key);
        findings.push({
          severity: "error",
          kind: "deadlock",
          title: `Deadlock: steps wait for each other in a loop (${members.map(label).join(", ")})`,
          lines: [why, ...back.reasons],
        });
      }
    }

    // ---- device states at the end of a part, and at each step's turn
    const apply = (st: Map<string, DeviceState>, calls: CallInfo[]) => {
      for (const c of calls) {
        const d = st.get(c.block)!;
        if (c.action.endState) d.state = c.action.endState;
        if (c.target !== undefined) d.pos = c.target;
      }
    };
    const initial = new Map<string, DeviceState>();
    for (const b of project.blocks) {
      const def = defs.get(b.id);
      if (!def) continue;
      const start = b.startPosition;
      initial.set(b.id, {
        state: b.initialState ?? def.initialState,
        pos: typeof start === "string" ? (b.positions[start] ?? 0) : (start ?? 0),
      });
    }
    const copy = (st: Map<string, DeviceState>) => new Map([...st].map(([k, v]) => [k, { ...v }]));
    // steps in the order they run (a step after every step it waits for), not the list order
    const runOrder = [...steps].sort((a, b) => donePreds(a.index).size - donePreds(b.index).size || a.index - b.index);
    const endOfPart = copy(initial);
    for (const s of runOrder) apply(endOfPart, s.calls);
    const atTurn = (i: number, from: Map<string, DeviceState> = endOfPart) => {
      const st = copy(from);
      const preds = donePreds(i);
      for (const s of runOrder) if (preds.has(s.index)) apply(st, s.calls);
      return st;
    };

    const holds = (leaf: Leaf, st: Map<string, DeviceState>): boolean | undefined => {
      if (!("block" in leaf)) return undefined;
      const d = st.get(leaf.block);
      if (!d) return undefined;
      // at a step's turn the earlier moves have finished, so actual and commanded position are both the last target
      const range = positionRange(leaf);
      if (range) return inRange(d.pos, range);
      return "is" in leaf && d.state === leaf.is;
    };
    const describeDevice = (leaf: Leaf, st: Map<string, DeviceState>) => {
      if (!("block" in leaf)) return "";
      const d = st.get(leaf.block)!;
      if ("commanded" in leaf) return `${leaf.block} is commanded to ${d.pos} mm`;
      return "position" in leaf ? `${leaf.block} is at ${d.pos} mm` : `${leaf.block} is ${d.state}`;
    };
    const produces = (c: CallInfo, leaf: Leaf) => {
      if (!("block" in leaf) || c.block !== leaf.block) return false;
      const range = positionRange(leaf);
      if (range) return c.target !== undefined && inRange(c.target, range);
      if (!("is" in leaf)) return false;
      return c.action.endState === leaf.is || c.action.during === leaf.is;
    };

    // ---- 2. what each step (and the interlocks on its actions) needs at its turn
    const needs = (i: number, leaf: Leaf, what: "start" | { held: string; interlock: string }) => {
      const st = atTurn(i);
      if (holds(leaf, st) !== false) return;
      const preds = donePreds(i);
      const producers = steps.filter((s) => !preds.has(s.index) && s.calls.some((c) => produces(c, leaf))).map((s) => s.index);
      const needText = describeCondition(leaf, names);
      const subject =
        what === "start"
          ? `${label(i)} cannot start until ${needText}`
          : `${what.held} in ${label(i)} is held by "${what.interlock}" until ${needText}`;
      if (!producers.length) {
        findings.push({
          severity: "error",
          kind: what === "start" ? "never-starts" : "held-forever",
          title: what === "start" ? `Step ${label(i)} can never start` : `${what.held} in step ${label(i)} is held forever`,
          lines: [
            `${subject}.`,
            `When its turn comes, ${describeDevice(leaf, st)}, and no step that can still run makes that true.`,
            ...("is" in leaf && leaf.is === "idle" && st.get(leaf.block)?.state === "done"
              ? [
                  `${leaf.block} stays done until it is reset. To test that it is not running, use NOT (${leaf.block} is running / working / timing) instead.`,
                ]
              : []),
          ],
        });
        return;
      }
      const loops = producers.map((p) => (p === i ? [] : mustPath(p, i)));
      if (loops.every((l) => l !== undefined)) {
        const lines = [`${subject} (when its turn comes, ${describeDevice(leaf, st)}).`];
        producers.forEach((p, k) => {
          const selfCommanded = typeof what === "object" && "commanded" in leaf && what.held.startsWith(`${leaf.block}.`);
          if (p === i && selfCommanded) {
            lines.push(`${leaf.block}'s commanded position only changes when one of its moves starts, so this move waits for itself.`);
            lines.push(`To hold only some moves, set the interlock to "when its target is above / below" instead.`);
          } else lines.push(p === i ? `Only its own actions make that true.` : `Only ${label(p)} makes that true, but:`);
          for (const reason of loops[k]!) lines.push(`  ${reason}`);
        });
        findings.push({
          severity: "error",
          kind: "deadlock",
          title: `Deadlock at step ${label(i)}`,
          lines,
        });
      }
    };

    for (const s of steps) {
      for (const leaf of allLeaves(s.cond)) if ("block" in leaf) needs(s.index, leaf, "start");
      const st = atTurn(s.index);
      for (const c of s.calls) {
        for (const il of inst.get(c.block)?.interlocks ?? []) {
          if (il.action !== c.action.id) continue;
          if (il.whenTarget && (c.target === undefined || !inRange(c.target, il.whenTarget))) continue;
          const name = il.name ?? `${c.block}.${c.action.id} interlock`;
          for (const leaf of allLeaves(il.requires)) {
            if ("block" in leaf) needs(s.index, leaf, { held: `${c.block}.${c.action.id}`, interlock: name });
          }
        }
      }
      const callConds = project.steps[s.index]!.actions.flatMap((a) => (typeof a === "string" || !a.startWhen ? [] : [a.startWhen]));
      for (const cc of callConds) for (const leaf of allLeaves(cc)) if ("block" in leaf) needs(s.index, leaf, "start");
    }

    // ---- 3. actions commanded from a state that would fault (first part from the initial states, then steady running)
    const faulty = new Set<string>();
    for (const [start, which] of [
      [initial, "for the first part"],
      [endOfPart, ""],
    ] as const) {
      for (const s of steps) {
        const st = atTurn(s.index, start);
        for (const c of s.calls) {
          const d = st.get(c.block)!;
          const skip = c.action.skipWhen === "inEndState" && d.state === c.action.endState;
          const key = `${s.index}|${c.block}.${c.action.id}`;
          if (c.action.from && !skip && !c.action.from.includes(d.state) && !faulty.has(key)) {
            faulty.add(key);
            findings.push({
              severity: "warning",
              kind: "may-fault",
              title: `${c.block}.${c.action.id} in step ${label(s.index)} may be commanded from the wrong state`,
              lines: [
                `When the step's turn comes${which ? ` ${which}` : ""}, ${c.block} is ${d.state}; ${c.action.id} is allowed from: ${c.action.from.join(", ")}.`,
              ],
            });
          }
          apply(st, [c]);
        }
      }
    }

    // ---- 4. conditions that can never be true at all
    const reachableStates = new Map<string, Set<string>>();
    const reachablePos = new Map<string, number[]>();
    for (const [id, d] of initial) {
      reachableStates.set(id, new Set([d.state]));
      reachablePos.set(id, [d.pos]);
    }
    for (const s of steps) {
      for (const c of s.calls) {
        if (c.action.endState) reachableStates.get(c.block)!.add(c.action.endState);
        if (c.action.during) reachableStates.get(c.block)!.add(c.action.during);
        if (c.target !== undefined) reachablePos.get(c.block)!.push(c.target);
      }
    }
    const everTrue = (leaf: Leaf) => {
      if (!("block" in leaf) || "distance" in leaf || !reachableStates.has(leaf.block) || rungDriven.has(leaf.block)) return true;
      const range = positionRange(leaf);
      if (range) {
        const ps = reachablePos.get(leaf.block)!;
        // the actual position passes through everything between targets; the commanded one only takes the targets
        if (range.commanded) return ps.some((p) => inRange(p, range));
        const lo = Math.min(...ps);
        const hi = Math.max(...ps);
        if (range.below !== undefined && !(lo < range.below)) return false;
        if (range.above !== undefined && !(hi > range.above)) return false;
        return true;
      }
      if (!("is" in leaf)) return true;
      return reachableStates.get(leaf.block)!.has(leaf.is);
    };
    project.steps.forEach((s, i) => {
      for (const leaf of allLeaves(s.completesWhen)) {
        if (!everTrue(leaf)) {
          findings.push({
            severity: "error",
            kind: "never-true",
            title: `Step ${label(i)} can never complete`,
            lines: [`It completes when ${describeCondition(leaf, names)}, but no step ever makes that true.`],
          });
        }
      }
    });
    for (const [name, c] of Object.entries(signals)) {
      for (const leaf of allLeaves(c)) {
        if (!everTrue(leaf)) {
          findings.push({
            severity: "warning",
            kind: "never-true",
            title: `Signal ${name} can never be on`,
            lines: [`It needs ${describeCondition(leaf, names)}, but no step ever makes that true.`],
          });
        }
      }
    }
  }
  if (mode !== "sequence") {
    // ---- 5. rules that no interlock protects
    type Literal = { leaf: Leaf; negated: boolean };
    const literals = (c: Condition, negated = false, seen = new Set<string>()): Literal[] => {
      if ("all" in c) return c.all.flatMap((x) => literals(x, negated, seen));
      if ("any" in c) return c.any.flatMap((x) => literals(x, negated, seen));
      if ("not" in c) return literals(c.not, !negated, seen);
      if ("signal" in c) {
        if (seen.has(c.signal) || !(c.signal in signals)) return [];
        seen.add(c.signal);
        return literals(signals[c.signal]!, negated, new Set(seen));
      }
      return [{ leaf: c, negated }];
    };
    const blocksMentioned = (c: Condition) => new Set(literals(c).flatMap((l) => blocksOfLeaf(l.leaf)));
    const canMakeTrue = (lit: Literal, block: string, action: Action, targets: number[]) => {
      const leaf = lit.leaf;
      // either axis moving can bring two axes closer together or further apart
      if ("distance" in leaf) return (leaf.block === block || leaf.distance.to === block) && action.needsTarget;
      if (!("block" in leaf) || leaf.block !== block) return false;
      const range = positionRange(leaf);
      if (range) {
        return targets.some((t) => {
          const inside = inRange(t, range);
          return lit.negated ? !inside : inside;
        });
      }
      if (!("is" in leaf)) return false;
      if (!lit.negated) return action.during === leaf.is || action.endState === leaf.is;
      // "not in state s" is only newly made true by an action that can start from s and leaves it
      const startsFromS = action.from === undefined || action.from.includes(leaf.is);
      const leaves =
        (action.during !== undefined && action.during !== leaf.is) || (action.endState !== undefined && action.endState !== leaf.is);
      return startsFromS && leaves;
    };
    /** The rule as "any of" branches, each a list of parts that must all be true (signals expanded; at most 64 branches). */
    const ruleBranches = (c: Condition, seen = new Set<string>()): Condition[][] => {
      if ("signal" in c && !seen.has(c.signal) && c.signal in signals)
        return ruleBranches(signals[c.signal]!, new Set([...seen, c.signal]));
      if ("any" in c) return c.any.flatMap((x) => ruleBranches(x, seen)).slice(0, 64);
      if ("all" in c) {
        let acc: Condition[][] = [[]];
        for (const x of c.all) {
          const bs = ruleBranches(x, seen);
          acc = acc.flatMap((a) => bs.map((b2) => [...a, ...b2])).slice(0, 64);
        }
        return acc;
      }
      return [[c]];
    };
    for (const rule of project.rules) {
      const lits = literals(rule.never);
      const ruleBlocks = blocksMentioned(rule.never);
      if (ruleBlocks.size < 2) continue;
      const used = new Map<string, { action: Action; targets: number[] }>();
      for (const s of steps) {
        for (const c of s.calls) {
          if (!ruleBlocks.has(c.block)) continue;
          const key = `${c.block}.${c.action.id}`;
          const u = used.get(key) ?? { action: c.action, targets: [] };
          if (c.target !== undefined) u.targets.push(c.target);
          used.set(key, u);
        }
      }
      for (const [key, u] of used) {
        const block = key.split(".")[0]!;
        if (!lits.some((l) => canMakeTrue(l, block, u.action, u.targets))) continue;
        // Every "any of" branch is a separate way for the rule to become true; each needs its own protection.
        const open: string[][] = [];
        for (const branch of ruleBranches(rule.never)) {
          const branchLits = branch.flatMap((c) => literals(c));
          if (!branchLits.some((l) => canMakeTrue(l, block, u.action, u.targets))) continue;
          const branchBlocks = new Set(branch.flatMap((c) => [...blocksMentioned(c)]));
          if (branchBlocks.size < 2) continue;
          // the blocks that matter for this block are the ones in the parts it is not in
          const otherSide = new Set(
            branch
              .map((c) => blocksMentioned(c))
              .filter((set) => !set.has(block))
              .flatMap((set) => [...set]),
          );
          const others = otherSide.size ? [...otherSide] : [...branchBlocks].filter((b) => b !== block);
          const guarded = (inst.get(block)?.interlocks ?? []).some(
            (il) => il.action === u.action.id && [...blocksMentioned(il.requires)].some((b) => others.includes(b)),
          );
          if (!guarded && !open.some((o) => o.join() === others.join())) open.push(others);
        }
        if (!open.length) continue;
        const branchesTotal = ruleBranches(rule.never).length;
        findings.push({
          severity: "warning",
          kind: "unprotected-rule",
          title: `Rule "${rule.name}": ${key} has no interlock protecting it`,
          lines:
            open.length === 1 && branchesTotal === 1
              ? [
                  `${key} can help make the rule true, and nothing on ${block} checks ${open[0]!.join(" / ")} before it runs.`,
                  `Only the step order keeps them apart; add an interlock on ${key} that requires ${open[0]!.join(" / ")} to be clear.`,
                ]
              : [
                  `The rule has ${branchesTotal} ways to become true ("any of"). ${key} can help make ${open.length === 1 ? "one of them" : `${open.length} of them`} true with no interlock checking:`,
                  ...open.map((o) => `• ${o.join(" / ")}`),
                  `Only the step order keeps them apart; add an interlock on ${key} for each.`,
                ],
        });
      }
    }

    // ---- 6. devices no step uses
    for (const b of project.blocks) {
      if (defs.has(b.id) && !b.inWhen && !b.resetWhen && !steps.some((s) => s.calls.some((c) => c.block === b.id))) {
        findings.push({
          severity: "warning",
          kind: "unused",
          title: `Block ${b.id} is not used by any step`,
          lines: ["It is on the machine but no step commands it. Remove it, or add it to a step."],
        });
      }
    }
  }
  // same finding twice (e.g. both arms in one loop) adds nothing
  const seen = new Set<string>();
  return findings.filter((f) => {
    const key = f.title + "|" + f.lines.join("|");
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function formatFindings(findings: Finding[]): string {
  if (!findings.length) return "Logic checks: no problems found.";
  const out = ["Logic checks (before running):"];
  for (const f of findings) {
    out.push(`  ${f.severity === "error" ? "ERROR  " : "WARNING"} ${f.title}`);
    for (const line of f.lines) out.push(`          ${line}`);
  }
  return out.join("\n");
}
