import type { Condition } from "../schema/condition.js";
import { describeCondition } from "../schema/condition.js";
import type { ProjectFile } from "../schema/project.js";
import { toRange } from "../schema/time.js";
import { cycleInfo, effectiveStart, partOffsets } from "./cycle.js";
import type { SimRun } from "./simulate.js";

/** One step in one steady cycle of a run: when it started, and what it was the last to wait for. */
export interface StepTiming {
  /** The cycle (of its subsystem) measured. */
  cycle: number;
  /** Start and finish, ms, from the end of the previous cycle (its Part complete step, or cycle-complete step). */
  startMs: number;
  doneMs?: number;
  /** The gate that finished last, the one that held the step back ("RH_angle done", "previous cycle complete"). */
  waitedFor: string;
  /** How long after the step became possible by its gates it really started, when more than PLC reaction, ms. */
  extraMs: number;
  /** After the step started: its actions waiting for a busy device or held by an interlock. */
  then: string[];
  /** Each action of the step (in the step's order): how long it ran, and how long after the step started it began. */
  actions: ActionTiming[];
}

export interface ActionTiming {
  block: string;
  action: string;
  /** started -> done, ms (undefined: not done in the run) */
  runMs?: number;
  /** step started -> action started, ms (0 when it started with the step) */
  waitMs: number;
  /** why it waited, in words ("TK_LH busy with LH_TK_home_kn", "held by its interlock: ...", "its own start condition") */
  why?: string;
}

const fmtS = (ms: number) => `${Math.round(ms) / 1000} s`;

/**
 * For each step, in one steady cycle of the run: start time and the gate that finished last ("waited for"), as the
 * arrows of a waterfall. The cycle measured is about 80 % into the run, so it is past the start-up.
 */
export function stepTimings(project: ProjectFile, run: SimRun): Map<string, StepTiming> {
  const out = new Map<string, StepTiming>();
  const info = cycleInfo(project);
  const rec = new Map(run.steps.map((s) => [`${s.step}#${s.part}`, s]));
  const at = (id: string, part: number) => rec.get(`${id}#${part}`);
  const typ = (v: Parameters<typeof toRange>[0] | undefined) => (v === undefined ? 0 : toRange(v).typ);
  const tol = 1 + 3 * typ(project.plc.scanTime) + typ(project.plc.inputDelay) + typ(project.plc.outputDelay);
  // trace lookups: the last time a moment / state happened at or before t
  const lastEvent = (kind: "moment" | "state", ref: string, t: number, part?: number, value?: string) => {
    let best: number | undefined;
    for (const e of run.trace) {
      if (e.t > t + 1e-6) break;
      if (e.kind !== kind || e.ref !== ref) continue;
      if (part !== undefined && e.part !== part) continue;
      if (value !== undefined && e.value !== value) {
        if (kind === "state") best = undefined; // left that state since
        continue;
      }
      best = e.t;
    }
    return best;
  };

  // "same part" links: a step of another subsystem is read for the same kit
  const off = project.simulation.crossSubsystem === "samePart" ? partOffsets(project, info) : undefined;
  const seqOfId = new Map(project.steps.map((s, i) => [s.id, info.seqOfStep[i]!]));
  info.sequences.forEach((seq, k) => {
    const other = (id: string, p: number) => {
      const o = seqOfId.get(id);
      return off && o !== undefined && o !== k ? p + off[k]! - off[o]! : p;
    };
    const ids = seq.indices.map((i) => project.steps[i]!.id);
    const parts = run.steps.filter((s) => ids.includes(s.step)).map((s) => s.part);
    if (!parts.length) return;
    const maxPart = Math.max(...parts);
    // a cycle about 80 % in, all of whose steps finished
    let K = Math.max(maxPart > 1 ? 1 : 0, Math.floor(maxPart * 0.8));
    while (K > 0 && ids.some((id) => at(id, K)?.doneAt === undefined)) K--;
    const completes = seq.indices.filter((i) => project.steps[i]!.partComplete).map((i) => project.steps[i]!.id);
    const endIds = completes.length ? completes : [seq.cycleCompleteStep];
    const prevEnds = endIds.map((id) => at(id, K - 1)?.doneAt).filter((t): t is number => t !== undefined);
    const firstStart = Math.min(...ids.map((id) => at(id, K)?.startedAt ?? Infinity));
    const t0 = K > 0 && prevEnds.length ? Math.max(...prevEnds) : firstStart;

    for (const i of seq.indices) {
      const step = project.steps[i]!;
      const r = at(step.id, K);
      if (r?.startedAt === undefined) continue;
      const start = r.startedAt;
      // the gates and when each was met
      const gates: { text: string; t: number }[] = [];
      const untimed: string[] = [];
      const visit = (c: Condition, label?: string) => {
        if ("all" in c) return c.all.forEach((x) => visit(x));
        if ("any" in c) {
          // met when the first of them was met
          const before = gates.length;
          c.any.forEach((x) => visit(x));
          const got = gates.splice(before);
          const first = got.filter((g) => g.t <= start + tol).sort((a, b) => a.t - b.t)[0];
          if (first) gates.push(first);
          return;
        }
        if ("signal" in c) {
          const s = project.signals[c.signal];
          if (s) visit(s, c.signal);
          else untimed.push(`signal ${c.signal}`);
          return;
        }
        const prev = "part" in c && c.part === "previous";
        const part = prev ? K - 1 : K;
        const sfx = prev ? " (previous cycle)" : "";
        if ("step" in c) {
          const g = at(c.step, other(c.step, part));
          const t = c.is === "done" ? g?.doneAt : c.is === "started" || c.is === "running" ? g?.startedAt : undefined;
          const isCycle = prev && c.is === "done" && c.step === seq.cycleCompleteStep && !project.steps[i]!.startWhen;
          if (t !== undefined)
            gates.push({ text: isCycle ? `previous cycle complete (${c.step})` : `${c.step} ${c.is.replace("_", " ")}${sfx}`, t });
          else if (!(prev && K === 0)) untimed.push(`${c.step} ${c.is.replace("_", " ")}${sfx}`);
          return;
        }
        if ("afterStep" in c) {
          const g = at(c.afterStep, other(c.afterStep, part));
          const base = c.event === "done" ? g?.doneAt : g?.startedAt;
          const d = c.delay === undefined ? 0 : toRange(c.delay).typ;
          if (base !== undefined) gates.push({ text: `${c.afterStep} ${c.event}${d ? ` + ${fmtS(d)}` : ""}${sfx}`, t: base + d });
          else untimed.push(describeCondition(c));
          return;
        }
        if ("after" in c) {
          const d = c.delay === undefined ? 0 : toRange(c.delay).typ;
          const t = lastEvent("moment", c.after, start, part);
          if (t !== undefined) gates.push({ text: `${c.after}${d ? ` + ${fmtS(d)}` : ""}${sfx}`, t: t + d });
          else untimed.push(describeCondition(c));
          return;
        }
        if ("block" in c && "is" in c) {
          const t = lastEvent("state", c.block, start, undefined, c.is);
          if (t !== undefined) gates.push({ text: `${c.block} is ${c.is}`, t });
          else untimed.push(describeCondition(c));
          return;
        }
        untimed.push(label ? `signal ${label}` : describeCondition(c));
      };
      const cond = effectiveStart(project, i, info);
      if (cond) visit(cond);
      // a step with no start condition of its own follows the step above: say so
      if (!step.startWhen && gates.length) {
        const above = gates.find((g) => !g.text.startsWith("previous cycle"));
        if (above) above.text = `${above.text} (step above)`;
      }
      const met = gates.filter((g) => g.t <= start + tol);
      const last = met.sort((a, b) => b.t - a.t)[0];
      const gateAt = last?.t ?? t0;
      let waitedFor = last?.text ?? (cond ? untimed.join(", ") || "its start condition" : "start of the cycle");
      const extraMs = Math.max(0, start - gateAt - tol);
      if (extraMs > 0) {
        if (step.takesFrom) waitedFor = `${waitedFor}, then a part in ${step.takesFrom}`;
        else if (untimed.length) waitedFor = `${waitedFor}, then ${untimed.join(", ")}`;
        else if (step.putsInto) waitedFor = `${waitedFor}, then room in ${step.putsInto}`;
      }
      const then: string[] = [];
      for (const a of run.actions.filter((x) => x.step === step.id && x.part === K)) {
        const s1 = (ms: number) => `${(ms / 1000).toFixed(1)} s`;
        if (a.queuedMs > tol) then.push(`${a.block} busy ${s1(a.queuedMs)}`);
        if (a.heldMs > tol)
          then.push(
            `${a.block}.${a.action} held ${s1(a.heldMs)} by its interlock${a.heldBy ? `: ${a.heldBy.replace(/^NOT \((.*)\) is false$/, "$1")}` : ""}`,
          );
      }
      then.splice(0, then.length, ...new Set(then));
      // each action, matched to the step's list in order (same device.action)
      const recs = run.actions.filter((x) => x.step === step.id && x.part === K);
      const used = new Set<number>();
      const actions: ActionTiming[] = step.actions.map((call) => {
        const [block = "", action = ""] = (typeof call === "string" ? call : call.do).split(".");
        const t = { block, action };
        const j = recs.findIndex((x, n) => !used.has(n) && x.block === t.block && x.action === t.action);
        if (j < 0) return { block: t.block, action: t.action, waitMs: 0 };
        used.add(j);
        const a = recs[j]!;
        const waitMs = Math.max(0, a.startedAt - start);
        let why: string | undefined;
        if (waitMs > tol) {
          const parts: string[] = [];
          if (a.queuedMs > tol) {
            const before = run.actions
              .filter((x) => x.block === a.block && x !== a && x.doneAt <= a.startedAt + tol)
              .sort((p, q) => q.doneAt - p.doneAt)[0];
            parts.push(`${a.block} busy${before ? ` with ${before.step}` : ""} ${(a.queuedMs / 1000).toFixed(1)} s`);
          }
          if (a.heldMs > tol)
            parts.push(
              `held ${(a.heldMs / 1000).toFixed(1)} s by its interlock${a.heldBy ? `: ${a.heldBy.replace(/^NOT \((.*)\) is false$/, "$1")}` : ""}`,
            );
          if (typeof call !== "string" && call.startWhen && a.requestedAt - start > tol) parts.push("its own start condition");
          why = parts.join("; ") || "PLC reaction";
        }
        return { block: a.block, action: a.action, runMs: a.doneAt - a.startedAt, waitMs, why };
      });
      out.set(step.id, {
        cycle: K,
        startMs: start - t0,
        doneMs: r.doneAt === undefined ? undefined : r.doneAt - t0,
        waitedFor,
        extraMs,
        then,
        actions,
      });
    }
  });
  return out;
}
