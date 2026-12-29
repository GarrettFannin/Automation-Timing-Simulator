import { useEffect, useMemo, useState, useRef } from "react";
import {
  ReactFlow,
  useReactFlow,
  Background,
  Controls,
  Handle,
  Position,
  MarkerType,
  type Node,
  type Edge,
  type BuiltInEdge,
  type NodeProps,
  type OnNodesChange,
  type Connection,
} from "@xyflow/react";
import { boxesOf, routeEdges, routedEdgeTypes } from "./RoutedEdge.js";
import { describeCondition } from "../../src/schema/condition.js";
import { type Step, handoff } from "../../src/schema/project.js";
import { cycleInfo } from "../../src/engine/cycle.js";
import { toRange } from "../../src/schema/time.js";
import { isUntitled } from "../../src/edit/model.js";
import type { TableTimings } from "./StepTable.js";
import { callTarget } from "../../src/validateProject.js";
import { andWith, leaves, same } from "./conditionOps.js";
import { flowNumbers } from "../../src/edit/flowNumbers.js";
import { stepsView, useStore } from "./store.js";

type StepNodeData = {
  number: string;
  bufName: (id: string) => string;
  step: Step;
  index: number;
  parts: number;
  partsDefault: boolean;
  loads: number;
  loadsDefault: boolean;
  cycleComplete: boolean;
  waits: string[];
  others: string[];
  /** the action rows: device type (colour), text, time */
  acts: ActRow[];
  /** "Ends when ..." when the step has its own completion condition */
  endsWhen?: string;
  /** the step's time in the last run (steady cycle), s */
  total?: string;
  /** the run's numbers are from before the last edit */
  stale: boolean;
  collapsed: boolean;
  /** shows the step or device selected elsewhere (dashed outline) */
  match?: boolean;
};
type ActRow = {
  cat: string;
  text: string;
  label?: string;
  /** "4.2 s", "≈" (depends on travel), "" (unknown) */
  time: string;
  /** "+1.7" after a run, when it waited after the step started */
  wait?: string;
  /** hover text: device type, planned time, why it waited */
  tip: string;
  own?: string;
};
type StepNode = Node<StepNodeData, "step">;
type EndData = { kind: "start" | "repeat"; text: string };
type EndNode = Node<EndData, "end">;
type ChartNode = StepNode | EndNode;

export const stepPos = (s: Step, i: number) => s.layout ?? { x: 40, y: 30 + i * 130 };

function StepBox({ data, selected }: NodeProps<StepNode>) {
  const { step, number, parts, partsDefault, loads, loadsDefault, cycleComplete, waits, others, bufName } = data;
  const take = step.takesFrom && handoff(step.takesFrom);
  const put = step.putsInto && handoff(step.putsInto);
  return (
    <div
      className={`node step ${parts ? "part-complete" : ""} ${partsDefault ? "default" : ""} ${loads ? "part-loaded" : ""} ${loadsDefault ? "load-default" : ""} ${selected ? "sel" : ""} ${data.match ? "match-mark" : ""}`}
      data-testid={`step-${step.id}`}
    >
      <Handle type="target" position={Position.Top} />
      <Handle type="target" position={Position.Right} id="prev-in" className="h-prev" isConnectable={false} />
      <Handle type="target" position={Position.Left} id="start-in" className="h-prev" isConnectable={false} />
      {loads > 0 && (
        <div
          className="load-banner"
          title={
            loadsDefault
              ? "No step is marked Part loaded, so parts count as entering at the first step. Tick Part loaded in the step panel."
              : "A workpiece first enters the machine when this step starts"
          }
        >
          ⬇ PART LOADED{loads > 1 ? ` × ${loads}` : ""}
          {loadsDefault ? " (default)" : ""}
        </div>
      )}
      {parts > 0 && (
        <div
          className="part-banner"
          title={
            partsDefault
              ? "No step is marked Part complete, so the last step counts. Tick Part complete in the step panel."
              : "A finished part leaves the machine when this step is done"
          }
        >
          ✔ PART COMPLETE{parts > 1 ? ` × ${parts}` : ""}
          {partsDefault ? " (default)" : ""}
        </div>
      )}
      {take && (
        <div
          className="buf-banner take"
          title={`The step waits for ${take.count > 1 ? `${take.count} parts` : "a part"} in ${take.buffer} and takes ${take.count > 1 ? "them" : "it"} as it starts`}
        >
          ⇥ TAKES FROM {bufName(take.buffer)}
          {take.count > 1 ? ` × ${take.count}` : ""}
        </div>
      )}
      <div className="step-head">
        <div className="node-head">
          <span className="badge" title="Step number in the starts-when flow (3_1, 3_2: steps that can run side by side)">
            {number}
          </span>
          {isUntitled(step.id) ? (
            <b className="step-title untitled" title="A new step: type its title in the side panel or the step table">
              untitled
            </b>
          ) : (
            <b className="step-title">{step.id}</b>
          )}
          {data.collapsed && (
            <span
              className="step-devs one-line"
              title={data.acts.map((a) => a.text + (a.label ? ` — ${a.label}` : "")).join("\n") || "Gate: no actions, no time"}
            >
              {data.acts.length ? [...new Set(data.acts.map((a) => a.text.split(".")[0]))].join(", ") : "gate"}
            </span>
          )}
          {cycleComplete && (
            <span className="tag" title="The cycle is complete when this step is done; Repeat goes from here">
              cycle complete
            </span>
          )}
          {data.total !== undefined && (
            <span
              className={`step-total ${data.stale ? "stale" : ""}`}
              title={
                data.stale
                  ? "From the last run; the machine has changed since. Run again (F5)."
                  : "The step's time in a steady cycle of the last run"
              }
            >
              {data.total}
            </span>
          )}
        </div>
        {!data.collapsed && step.name && (
          <div className="node-id one-line" title={step.name}>
            {step.name}
          </div>
        )}
        {!data.collapsed &&
          waits.map((w, i) => (
            <div key={`w${i}`} className="wait one-line" title={`Also waits for: ${w}`}>
              ⧗ {w}
            </div>
          ))}
        {!data.collapsed &&
          others.map((w, i) => (
            <div key={`o${i}`} className="wait handshake one-line" title={`Waits for a step of another subsystem: ${w}`}>
              ⇄ {w}
            </div>
          ))}
      </div>
      {data.collapsed ? null : (
        <div className="step-acts">
          {data.acts.length === 0 && (
            <div className="gate-line" title="A step with no actions: it only waits for its start condition and takes no time">
              Gate: no time
            </div>
          )}
          {data.acts.map((a, i) => (
            <div key={i} className="act-row" title={a.tip}>
              <span className={`act-stripe c-${a.cat}`} />
              <span className="act-text one-line">
                {a.text}
                {a.own ? " ⏱" : ""}
                {a.label ? <span className="muted"> — {a.label}</span> : null}
              </span>
              <span className={`act-time ${data.stale ? "stale" : ""}`}>
                {a.time}
                {a.wait ? <span className="act-wait"> {a.wait}</span> : null}
              </span>
            </div>
          ))}
          {data.endsWhen && (
            <div className="ends-when one-line" title={data.endsWhen}>
              Ends when: {data.endsWhen}
            </div>
          )}
        </div>
      )}
      {put && (
        <div
          className="buf-banner put"
          title={`The step waits for room in ${put.buffer}; the part${put.count > 1 ? "s go" : " goes"} in when the step is done`}
        >
          ⇤ PUTS INTO {bufName(put.buffer)}
          {put.count > 1 ? ` × ${put.count}` : ""}
        </div>
      )}
      <Handle type="source" position={Position.Bottom} />
      <Handle type="source" position={Position.Right} id="prev-out" className="h-prev" style={{ top: "70%" }} isConnectable={false} />
      <Handle type="source" position={Position.Left} id="repeat-out" className="h-prev" style={{ top: "70%" }} isConnectable={false} />
    </div>
  );
}

/** The Start and Repeat boxes: where each cycle enters, and the loop back for the next one. */
function EndBox({ data, selected }: NodeProps<EndNode>) {
  return (
    <div className={`node end ${data.kind} ${selected ? "sel" : ""}`} data-testid={`${data.kind}-box`}>
      {data.kind === "start" ? (
        <>
          <Handle type="target" position={Position.Left} id="loop-in" className="h-prev" isConnectable={false} />
          <div className="end-title">▶ START</div>
          <div className="end-text">{data.text}</div>
          <Handle type="source" position={Position.Bottom} isConnectable={false} />
        </>
      ) : (
        <>
          <Handle type="target" position={Position.Top} isConnectable={false} />
          <div className="end-title">↻ REPEAT</div>
          <div className="end-text">{data.text}</div>
          <Handle type="source" position={Position.Left} id="loop-out" className="h-prev" isConnectable={false} />
        </>
      )}
    </div>
  );
}

const nodeTypes = { step: StepBox, end: EndBox };

const edgeTypes = routedEdgeTypes;

/** Seconds as the boxes show them: 4.2 s, 0.35 s, 38 s. */
const secs = (ms: number) => `${ms >= 10000 ? Math.round(ms / 1000) : ms >= 100 ? Math.round(ms / 100) / 10 : Math.round(ms / 10) / 100} s`;

export function StepChart(props: { onSelectionIds: (ids: string[]) => void; timings?: TableTimings; collapsed?: boolean }) {
  const { project, update, select, selection, notify, scope, docId, def } = useStore();
  // matches: from the step table while it is open (the cell under its cursor), else from the selection
  const [tableMatch, setTableMatch] = useState<{ kind: string; ids: string[] } | null>(null);
  useEffect(() => {
    const h = (e: Event) => setTableMatch((e as CustomEvent).detail);
    window.addEventListener("ats:match", h);
    return () => window.removeEventListener("ats:match", h);
  }, []);
  const showMatches = (() => {
    try {
      return localStorage.getItem("ats.matches") !== "0";
    } catch {
      return true;
    }
  })();
  const match =
    tableMatch ??
    (!showMatches
      ? null
      : selection.kind === "step"
        ? { kind: "step", ids: [selection.id] }
        : selection.kind === "block"
          ? { kind: "device", ids: [selection.id] }
          : null);
  const matchKey = match ? `${match.kind}:${match.ids.join(",")}` : "";
  // remember where the chart is looking, to place new steps and to come back to the same view
  const rf = useReactFlow();
  const [restore] = useState(() => {
    if (stepsView.docId !== docId) stepsView.byScope.clear();
    return stepsView.byScope.get(scope);
  });
  // a step picked in the step table: bring its box into view (keeping the zoom)
  useEffect(() => {
    const focus = (e: Event) => {
      const id = (e as CustomEvent<string>).detail;
      const n = rf.getNode(id);
      const el = document.querySelector(".chart-part .react-flow") ?? document.querySelector(".react-flow");
      if (!n || !el) return;
      const vp = rf.getViewport();
      const w = el.clientWidth;
      const h = el.clientHeight;
      const nx = n.position.x * vp.zoom + vp.x;
      const ny = n.position.y * vp.zoom + vp.y;
      const nw = (n.measured?.width ?? 200) * vp.zoom;
      const nh = (n.measured?.height ?? 60) * vp.zoom;
      if (nx >= 0 && ny >= 0 && nx + nw <= w && ny + nh <= h) return;
      void rf.setCenter(n.position.x + (n.measured?.width ?? 200) / 2, n.position.y + (n.measured?.height ?? 60) / 2, {
        zoom: vp.zoom,
        duration: 200,
      });
    };
    window.addEventListener("ats:focus-step", focus);
    return () => window.removeEventListener("ats:focus-step", focus);
  }, [rf]);
  // after "Arrange": show the top of the chart, readable
  useEffect(() => {
    const top = () => void rf.setViewport({ x: 0, y: 0, zoom: 0.75 }, { duration: 200 });
    window.addEventListener("ats:chart-top", top);
    return () => window.removeEventListener("ats:chart-top", top);
  }, [rf]);
  useEffect(() => {
    stepsView.docId = docId;
    stepsView.scope = scope;
    stepsView.live = () => rf.getViewport();
    return () => {
      const v = rf.getViewport();
      stepsView.last = v;
      stepsView.byScope.set(scope, v);
      stepsView.live = undefined;
    };
  }, [rf, docId, scope]);
  const info = useMemo(() => cycleInfo(project), [project]);
  const marked = project.steps.some((s) => s.partComplete !== undefined);
  const loadMarked = project.steps.some((s) => s.partLoaded !== undefined);
  // the steps shown: one subsystem's, or all of them
  const seq = info.sequences.find((q) => q.id === scope) ?? info.sequences[0]!;
  const list = useMemo(() => (scope ? project.steps.filter((s) => s.subsystem === scope) : project.steps), [project.steps, scope]);
  const inList = useMemo(() => new Set(list.map((s) => s.id)), [list]);
  const nameOfStep = (id: string) => id;
  const numbers = useMemo(() => flowNumbers(project), [project]);

  const derived: ChartNode[] = useMemo(() => {
    const ns: ChartNode[] = list.map((s, i) => {
      const waits = leaves(s.startWhen)
        .filter((l) => !("step" in l.leaf) && !("afterStep" in l.leaf))
        .map((l) => describeCondition(l.leaf));
      // steps of other subsystems are not on this chart: list them in the box
      const others = leaves(s.startWhen)
        .filter((l) => ("step" in l.leaf && !inList.has(l.leaf.step)) || ("afterStep" in l.leaf && !inList.has(l.leaf.afterStep)))
        .map((l) => describeCondition(l.leaf, nameOfStep));
      const parts = info.partSteps.find((p) => p.id === s.id)?.count ?? 0;
      const loads = info.loadSteps.find((p) => p.id === s.id)?.count ?? 0;
      const tm = props.timings?.map.get(s.id);
      const acts: ActRow[] = s.actions.map((call, k) => {
        const t = callTarget(call);
        const c = typeof call === "string" ? undefined : call;
        const b = project.blocks.find((x) => x.id === t.block);
        const d = b ? def(b.type) : undefined;
        // the time it is set to: this step's own time, else the sum of the device's timed phases (travel: ≈)
        let planned: number | undefined;
        let travel = false;
        if (c?.time !== undefined) planned = toRange(c.time).typ;
        else {
          const phases = d?.actions.find((x) => x.id === t.action)?.phases ?? [];
          if (phases.length) planned = 0;
          for (const ph of phases) {
            if ("move" in ph) travel = true;
            else if (typeof ph.duration === "number") planned! += ph.duration;
            else {
              const v = b?.params[ph.duration];
              if (v === undefined || typeof v === "boolean") planned = undefined;
              else if (planned !== undefined) planned += toRange(v).typ;
            }
          }
        }
        const run = tm?.actions[k];
        const ran = run?.runMs !== undefined;
        const time = ran ? secs(run.runMs!) : travel ? (planned ? `≈${secs(planned)}+` : "≈") : planned !== undefined ? secs(planned) : "";
        const wait = ran && run.waitMs >= 50 ? `+${(run.waitMs / 1000).toFixed(1)}` : undefined;
        const tip = [
          `${t.block}.${t.action}${t.to !== undefined ? ` to ${t.to}` : ""}${d ? ` (${d.name})` : ""}`,
          c?.label ? `Does: ${c.label}` : "",
          planned !== undefined
            ? `Set to ${secs(planned)}${travel ? " plus travel" : ""}${c?.time !== undefined ? " in this step" : ""}`
            : travel
              ? "Time depends on the travel"
              : "",
          ran
            ? `Last run: ran ${secs(run.runMs!)}${wait ? `, started ${secs(run.waitMs)} after the step: ${run.why ?? ""}` : ""}${props.timings?.stale ? " (before the last edit)" : ""}`
            : "",
          c?.startWhen ? `Starts when (inside the step): ${describeCondition(c.startWhen)}` : "",
        ]
          .filter(Boolean)
          .join("\n");
        return {
          cat: d?.category ?? "Other",
          text: `${t.block}.${t.action}${t.to !== undefined ? ` → ${t.to}` : ""}`,
          ...(c?.label ? { label: c.label } : {}),
          time,
          ...(wait ? { wait } : {}),
          tip,
          ...(c?.startWhen ? { own: describeCondition(c.startWhen) } : {}),
        };
      });
      const total = tm?.doneMs !== undefined ? secs(tm.doneMs - tm.startMs) : undefined;
      // this step shows the matched step or device: it is it, uses it, or waits for it
      const words = new Set(
        (JSON.stringify([s.startWhen ?? null, s.completesWhen ?? null]).match(/[A-Za-z][A-Za-z0-9_]*/g) ?? []) as string[],
      );
      const isMatch =
        !!match &&
        match.ids.length > 0 &&
        (match.kind === "device"
          ? s.actions.some((c) => match.ids.includes(callTarget(c).block)) || match.ids.some((id) => words.has(id))
          : (match.ids.includes(s.id) && !(selection.kind === "step" && selection.id === s.id)) || match.ids.some((id) => words.has(id)));
      return {
        id: s.id,
        type: "step" as const,
        position: stepPos(s, i),
        data: {
          number: numbers.get(s.id) ?? String(i + 1),
          bufName: (b: string) => project.buffers.find((x) => x.id === b)?.name ?? b,
          step: s,
          index: i,
          parts,
          partsDefault: parts > 0 && !marked,
          loads,
          loadsDefault: loads > 0 && !loadMarked,
          cycleComplete: s.id === seq.cycleCompleteStep,
          waits,
          others,
          acts,
          ...(s.completesWhen ? { endsWhen: describeCondition(s.completesWhen) } : {}),
          ...(total !== undefined ? { total } : {}),
          stale: !!props.timings?.stale,
          collapsed: !!props.collapsed,
          match: isMatch,
        },
        selected: selection.kind === "step" && selection.id === s.id,
      };
    });
    const ps = list.map((s, i) => stepPos(s, i));
    const first = ps[0]!;
    const ci = list.findIndex((s) => s.id === seq.cycleCompleteStep);
    const bottom = Math.max(...ps.map((p) => p.y));
    const one = seq.nextCycleStarts === "afterCycle";
    ns.push({
      id: "__start",
      type: "end" as const,
      position: { x: first.x + 20, y: Math.min(...ps.map((p) => p.y)) - 120 },
      data: { kind: "start", text: one ? "next cycle: when this one is complete" : "next cycle: as soon as step 1 may (cycles overlap)" },
      draggable: false,
      selected: selection.kind === "start",
    });
    ns.push({
      id: "__repeat",
      type: "end" as const,
      position: { x: (ps[ci] ?? first).x + 20, y: bottom + 150 },
      data: { kind: "repeat", text: `after "${list[ci]?.name ?? seq.cycleCompleteStep}"` },
      draggable: false,
      selected: selection.kind === "start",
    });
    return ns;
  }, [
    list,
    inList,
    info,
    seq,
    marked,
    loadMarked,
    selection,
    project.buffers,
    numbers,
    props.timings,
    props.collapsed,
    project.blocks,
    def,
    matchKey,
  ]);
  const [nodes, setNodes] = useState<ChartNode[]>(derived);
  // Escape clears the diagram's own (multi-)selection as well
  // keep the diagram's own (multi-)selection; the store's selection only adds a highlight
  useEffect(
    () =>
      setNodes(
        (prev) => derived.map((n) => ({ ...n, selected: n.selected || !!prev.find((x) => x.id === n.id)?.selected })) as ChartNode[],
      ),
    [derived],
  );
  // Escape, placing and pasting: exactly these boxes are selected, nothing else
  const { only } = useStore();
  const mountedAt = useRef(only.n);
  useEffect(() => {
    // on opening the diagram, only a selection made just before (placing from another tab) applies
    if (!only.n || (only.n === mountedAt.current && Date.now() - only.at > 1500)) return;
    setNodes((ns) => ns.map((n) => ({ ...n, selected: only.ids.includes(n.id) })) as typeof ns);
  }, [only]);

  const loopOffset = useMemo(() => {
    const ps = list.map((s, i) => stepPos(s, i));
    const minX = Math.min(...ps.map((p) => p.x));
    const ci = Math.max(
      0,
      list.findIndex((s) => s.id === seq.cycleCompleteStep),
    );
    const loopX = Math.min((ps[ci] ?? ps[0]!).x, ps[0]!.x) + 20;
    return Math.max(40, loopX - minX + 50);
  }, [list, seq]);

  const baseEdges: (Edge | BuiltInEdge)[] = useMemo(() => {
    const out: (Edge | BuiltInEdge)[] = [
      { id: "__start-edge", source: "__start", target: list[0]!.id, className: "edge-cycle", markerEnd: { type: MarkerType.ArrowClosed } },
      // the other entry steps (they wait for no step of the same cycle) also start from Start
      ...seq.entries
        .map((i) => project.steps[i]!)
        .filter((st) => st.id !== list[0]!.id && inList.has(st.id))
        .filter(
          (st) =>
            !leaves(st.startWhen).some(
              (l) => "step" in l.leaf && l.leaf.part === "previous" && l.leaf.is === "done" && l.leaf.step === seq.cycleCompleteStep,
            ),
        )
        .map((st) => ({
          id: `__start-${st.id}`,
          source: "__start",
          target: st.id,
          label: seq.nextCycleStarts === "afterCycle" ? "previous cycle complete" : "start",
          className: "edge-cycle",
          markerEnd: { type: MarkerType.ArrowClosed },
        })),
      {
        id: "__repeat-in",
        source: seq.cycleCompleteStep,
        target: "__repeat",
        label: "cycle complete",
        className: "edge-cycle",
        markerEnd: { type: MarkerType.ArrowClosed },
      },
      {
        id: "__repeat-loop",
        source: "__repeat",
        sourceHandle: "loop-out",
        target: "__start",
        targetHandle: "loop-in",
        label: "next cycle",
        className: "edge-loop",
        type: "smoothstep",
        // round the outside of every step box
        pathOptions: { offset: loopOffset, borderRadius: 16 },
        markerEnd: { type: MarkerType.ArrowClosed },
      },
    ];
    list.forEach((s, i) => {
      if (!s.startWhen) {
        if (i > 0) {
          out.push({
            id: `default:${s.id}`,
            source: list[i - 1]!.id,
            target: s.id,
            label: "next in list",
            className: "edge-default",
            markerEnd: { type: MarkerType.ArrowClosed },
            selected: selection.kind === "stepEdge" && selection.step === s.id && selection.path === "default",
          });
        }
        return;
      }
      for (const l of leaves(s.startWhen)) {
        const c = l.leaf;
        let from: string | undefined;
        let label = "";
        let prev = false;
        if ("step" in c) {
          from = c.step;
          prev = c.part === "previous";
          label = c.is === "done" ? "" : c.is;
        } else if ("afterStep" in c) {
          from = c.afterStep;
          prev = c.part === "previous";
          const d = c.delay === undefined ? "" : typeof c.delay === "number" ? ` +${c.delay}ms` : ` +${c.delay.typ}ms`;
          label = `${c.event}${d}`;
        }
        if (!from || !inList.has(from)) continue;
        // "the previous cycle is complete" is drawn from Start, like the first step's
        if ("step" in c && prev && c.is === "done" && c.step === seq.cycleCompleteStep) {
          out.push({
            id: `cond:${s.id}:${l.path.join(".")}`,
            source: "__start",
            target: s.id,
            label: `previous cycle complete${l.direct ? "" : " (in OR/NOT)"}`,
            className: `edge-cycle ${l.direct ? "" : "edge-indirect"}`,
            markerEnd: { type: MarkerType.ArrowClosed },
            data: { step: s.id, path: l.path },
            selected: selection.kind === "stepEdge" && selection.step === s.id && same(selection.path, l.path),
          });
          continue;
        }
        if (prev) label = `${label ? label + ", " : ""}previous cycle`;
        if (!l.direct) label = `${label ? label + " " : ""}(in OR/NOT)`;
        out.push({
          id: `cond:${s.id}:${l.path.join(".")}`,
          source: from,
          target: s.id,
          // lines to the previous cycle go round the right-hand side, away from the normal flow
          ...(prev ? { sourceHandle: "prev-out", targetHandle: "prev-in" } : {}),
          label: label || undefined,
          className: `${prev ? "edge-prev" : "edge-step"} ${l.direct ? "" : "edge-indirect"}`,
          markerEnd: { type: MarkerType.ArrowClosed },
          data: { step: s.id, path: l.path },
          selected: selection.kind === "stepEdge" && selection.step === s.id && same(selection.path, l.path),
        });
      }
    });
    return out;
  }, [list, inList, selection, seq, loopOffset, project.steps]);

  // every line drawn square in the gaps, worked out from where the boxes are now (also while dragging)
  const edges: (Edge | BuiltInEdge)[] = useMemo(() => {
    const routed = routeEdges(baseEdges as Edge[], nodes, (e) =>
      e.id === "__repeat-loop" ? undefined : e.sourceHandle === "prev-out" ? "side" : "down",
    );
    // the loop from Repeat back to Start: left round every box
    const boxes = boxesOf(nodes);
    const rep = boxes.get("__repeat");
    const st = boxes.get("__start");
    if (!rep || !st) return routed;
    const left = Math.min(...[...boxes.values()].map((b) => b.x)) - 40;
    const S = { x: rep.x, y: rep.y + rep.h * 0.7 };
    const T = { x: st.x, y: st.y + st.h / 2 };
    const points = [S, { x: left, y: S.y }, { x: left, y: T.y }, T];
    return routed.map((e) => (e.id === "__repeat-loop" ? ({ ...e, type: "routed", data: { ...(e.data ?? {}), points } } as Edge) : e));
  }, [baseEdges, nodes]);

  const onNodesChange: OnNodesChange<ChartNode> = (changes) => setNodes((ns) => changes.applyTo(ns));

  const onConnect = (c: Connection) => {
    if (!c.source || !c.target || c.source.startsWith("__") || c.target.startsWith("__")) return;
    const si = list.findIndex((s) => s.id === c.source);
    const ti = list.findIndex((s) => s.id === c.target);
    if (si < 0 || ti < 0) return;
    const above = ti > 0 ? list[ti - 1]!.id : undefined;
    // a line up the chart (from a box lower down to one higher up) means "wait for the previous cycle"
    const previous = si === ti || stepPos(list[si]!, si).y > stepPos(list[ti]!, ti).y + 40;
    const leaf = { step: c.source, is: "done" as const, ...(previous ? { part: "previous" as const } : {}) };
    update((p) => {
      const t = p.steps.find((x) => x.id === c.target)!;
      if (leaves(t.startWhen).some((l) => same(l.leaf, leaf))) return;
      if (!t.startWhen && above && !(above === c.source && !previous)) {
        // writing startWhen replaces "after the step above", so keep that as well
        t.startWhen = { all: [{ step: above, is: "done" }, leaf] };
      } else {
        t.startWhen = andWith(t.startWhen, leaf);
      }
    });
    select({ kind: "step", id: c.target });
    const nm = (id: string) => `"${nameOfStep(id)}"`;
    notify(
      previous
        ? `${nm(c.target)} now waits for ${nm(c.source)} to be done in the previous cycle (a line up the chart means the previous cycle). Click the line to change it.`
        : `${nm(c.target)} now waits for ${nm(c.source)} to be done. Click the line to change it.`,
    );
  };

  return (
    <ReactFlow
      nodes={nodes}
      edges={edges}
      nodeTypes={nodeTypes}
      edgeTypes={edgeTypes}
      onNodesChange={onNodesChange}
      onConnect={onConnect}
      onNodeDragStop={(_e, _n, dragged) =>
        update((p) => {
          for (const n of dragged) {
            const s = p.steps.find((x) => x.id === n.id);
            if (s) s.layout = { x: Math.round(n.position.x), y: Math.round(n.position.y) };
          }
        })
      }
      onNodeClick={(_e, n) => select(n.id.startsWith("__") ? { kind: "start" } : { kind: "step", id: n.id })}
      onEdgeClick={(_e, e) => {
        if (e.id.startsWith("__")) select({ kind: "start" });
        else if (e.id.startsWith("default:")) select({ kind: "stepEdge", step: e.target, path: "default" });
        else select({ kind: "stepEdge", step: e.target, path: (e.data as { path: (number | "n")[] }).path });
      }}
      onPaneClick={() => select({ kind: "project" })}
      onSelectionChange={({ nodes: ns }) => props.onSelectionIds(ns.map((n) => n.id).filter((id) => !id.startsWith("__")))}
      deleteKeyCode={null}
      multiSelectionKeyCode={["Shift", "Control"]}
      fitView={!restore}
      {...(restore ? { defaultViewport: restore } : {})}
      fitViewOptions={{ padding: 0.2, maxZoom: 1 }}
      minZoom={0.2}
      proOptions={{ hideAttribution: false }}
    >
      <Background gap={20} />
      <Controls showInteractive={false} />
    </ReactFlow>
  );
}
