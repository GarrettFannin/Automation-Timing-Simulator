import { useEffect, useMemo, useState } from "react";
import {
  ReactFlow,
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
import { describeCondition } from "../../src/schema/condition.js";
import type { Step } from "../../src/schema/project.js";
import { cycleInfo } from "../../src/engine/cycle.js";
import { callTarget } from "../../src/validateProject.js";
import { andWith, leaves, same } from "./conditionOps.js";
import { useStore } from "./store.js";

type StepNodeData = { step: Step; index: number; parts: number; partsDefault: boolean; loads: number; loadsDefault: boolean; cycleComplete: boolean; waits: string[] };
type StepNode = Node<StepNodeData, "step">;
type EndData = { kind: "start" | "repeat"; text: string };
type EndNode = Node<EndData, "end">;
type ChartNode = StepNode | EndNode;

export const stepPos = (s: Step, i: number) => s.layout ?? { x: 40, y: 30 + i * 130 };

function StepBox({ data, selected }: NodeProps<StepNode>) {
  const { step, index, parts, partsDefault, loads, loadsDefault, cycleComplete, waits } = data;
  return (
    <div
      className={`node step ${parts ? "part-complete" : ""} ${partsDefault ? "default" : ""} ${loads ? "part-loaded" : ""} ${loadsDefault ? "load-default" : ""} ${selected ? "sel" : ""}`}
      data-testid={`step-${step.id}`}
    >
      <Handle type="target" position={Position.Top} />
      <Handle type="target" position={Position.Right} id="prev-in" className="h-prev" isConnectable={false} />
      <Handle type="target" position={Position.Left} id="start-in" className="h-prev" isConnectable={false} />
      {loads > 0 && (
        <div className="load-banner" title={loadsDefault ? "No step is marked Part loaded, so parts count as entering at the first step. Tick Part loaded in the step panel." : "A workpiece first enters the machine when this step starts"}>
          ⬇ PART LOADED{loads > 1 ? ` × ${loads}` : ""}
          {loadsDefault ? " (default)" : ""}
        </div>
      )}
      {parts > 0 && (
        <div className="part-banner" title={partsDefault ? "No step is marked Part complete, so the last step counts. Tick Part complete in the step panel." : "A finished part leaves the machine when this step is done"}>
          ✔ PART COMPLETE{parts > 1 ? ` × ${parts}` : ""}
          {partsDefault ? " (default)" : ""}
        </div>
      )}
      <div className="node-head">
        <span className="badge">{index + 1}</span>
        <b>{step.name ?? step.id}</b>
        {cycleComplete && <span className="tag" title="The cycle is complete when this step is done; Repeat goes from here">cycle complete</span>}
      </div>
      <div className="node-id">{step.id}</div>
      <div className="node-body">
        {step.actions.length === 0 && <div className="muted">no actions</div>}
        {step.actions.map((a, i) => {
          const t = callTarget(a);
          return (
            <div key={i} className="act">
              ▸ {t.block}.{t.action}
              {t.to !== undefined ? ` → ${t.to}` : ""}
              {typeof a === "object" && a.startWhen ? " ⏱" : ""}
            </div>
          );
        })}
        {waits.map((w, i) => (
          <div key={`w${i}`} className="wait" title="Also waits for this (not a step)">
            ⧗ {w}
          </div>
        ))}
      </div>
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

export function StepChart(props: { onSelectionIds: (ids: string[]) => void }) {
  const { project, update, select, selection, notify } = useStore();
  const info = useMemo(() => cycleInfo(project), [project]);
  const marked = project.steps.some((s) => s.partComplete !== undefined);
  const loadMarked = project.steps.some((s) => s.partLoaded !== undefined);

  const derived: ChartNode[] = useMemo(() => {
    const ns: ChartNode[] = project.steps.map((s, i) => {
      const waits = leaves(s.startWhen)
        .filter((l) => !("step" in l.leaf) && !("afterStep" in l.leaf))
        .map((l) => describeCondition(l.leaf));
      const parts = info.partSteps.find((p) => p.id === s.id)?.count ?? 0;
      const loads = info.loadSteps.find((p) => p.id === s.id)?.count ?? 0;
      return {
        id: s.id,
        type: "step" as const,
        position: stepPos(s, i),
        data: {
          step: s,
          index: i,
          parts,
          partsDefault: parts > 0 && !marked,
          loads,
          loadsDefault: loads > 0 && !loadMarked,
          cycleComplete: s.id === info.cycleCompleteStep,
          waits,
        },
        selected: selection.kind === "step" && selection.id === s.id,
      };
    });
    const ps = project.steps.map((s, i) => stepPos(s, i));
    const first = ps[0]!;
    const ci = project.steps.findIndex((s) => s.id === info.cycleCompleteStep);
    const bottom = Math.max(...ps.map((p) => p.y));
    const one = info.nextCycleStarts === "afterCycle";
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
      data: { kind: "repeat", text: `after "${project.steps[ci]?.name ?? info.cycleCompleteStep}"` },
      draggable: false,
      selected: selection.kind === "start",
    });
    return ns;
  }, [project.steps, info, marked, loadMarked, selection]);
  const [nodes, setNodes] = useState<ChartNode[]>(derived);
  // keep the diagram's own (multi-)selection; the store's selection only adds a highlight
  useEffect(() => setNodes((prev) => derived.map((n) => ({ ...n, selected: n.selected || !!prev.find((x) => x.id === n.id)?.selected })) as ChartNode[]), [derived]);

  const loopOffset = useMemo(() => {
    const ps = project.steps.map((s, i) => stepPos(s, i));
    const minX = Math.min(...ps.map((p) => p.x));
    const ci = Math.max(0, project.steps.findIndex((s) => s.id === info.cycleCompleteStep));
    const loopX = Math.min((ps[ci] ?? ps[0]!).x, ps[0]!.x) + 20;
    return Math.max(40, loopX - minX + 50);
  }, [project.steps, info]);

  const edges: (Edge | BuiltInEdge)[] = useMemo(() => {
    const out: (Edge | BuiltInEdge)[] = [
      { id: "__start-edge", source: "__start", target: project.steps[0]!.id, className: "edge-cycle", markerEnd: { type: MarkerType.ArrowClosed } },
      {
        id: "__repeat-in",
        source: info.cycleCompleteStep,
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
    project.steps.forEach((s, i) => {
      if (!s.startWhen) {
        if (i > 0) {
          out.push({
            id: `default:${s.id}`,
            source: project.steps[i - 1]!.id,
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
        if (!from) continue;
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
  }, [project.steps, selection, info, loopOffset]);

  const onNodesChange: OnNodesChange<ChartNode> = (changes) => setNodes((ns) => changes.applyTo(ns));

  const onConnect = (c: Connection) => {
    if (!c.source || !c.target || c.source.startsWith("__") || c.target.startsWith("__")) return;
    const si = project.steps.findIndex((s) => s.id === c.source);
    const ti = project.steps.findIndex((s) => s.id === c.target);
    if (si < 0 || ti < 0) return;
    // a line to a step listed above means "wait for the previous cycle": the same cycle would wait forever
    const previous = si >= ti;
    const leaf = { step: c.source, is: "done" as const, ...(previous ? { part: "previous" as const } : {}) };
    update((p) => {
      const t = p.steps[ti]!;
      if (leaves(t.startWhen).some((l) => same(l.leaf, leaf))) return;
      if (!t.startWhen && ti > 0 && !(project.steps[ti - 1]!.id === c.source && !previous)) {
        // writing startWhen replaces "after the step above", so keep that as well
        t.startWhen = { all: [{ step: p.steps[ti - 1]!.id, is: "done" }, leaf] };
      } else {
        t.startWhen = andWith(t.startWhen, leaf);
      }
    });
    select({ kind: "step", id: c.target });
    const nm = (id: string) => `"${project.steps.find((s) => s.id === id)?.name ?? id}"`;
    notify(
      previous
        ? `${nm(c.target)} now waits for ${nm(c.source)} to be done in the previous cycle (a line to a step above means the previous cycle). Click the line to change it.`
        : `${nm(c.target)} now waits for ${nm(c.source)} to be done. Click the line to change it.`,
    );
  };

  return (
    <ReactFlow
      nodes={nodes}
      edges={edges}
      nodeTypes={nodeTypes}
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
      fitView
      fitViewOptions={{ padding: 0.2, maxZoom: 1 }}
      minZoom={0.2}
      proOptions={{ hideAttribution: false }}
    >
      <Background gap={20} />
      <Controls showInteractive={false} />
    </ReactFlow>
  );
}
