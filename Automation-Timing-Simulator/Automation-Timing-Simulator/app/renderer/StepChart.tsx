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
  type NodeProps,
  type OnNodesChange,
  type Connection,
} from "@xyflow/react";
import { describeCondition } from "../../src/schema/condition.js";
import type { Step } from "../../src/schema/project.js";
import { callTarget } from "../../src/validateProject.js";
import { andWith, leaves, same } from "./conditionOps.js";
import { useStore } from "./store.js";

type StepNodeData = { step: Step; index: number; partDone: boolean; waits: string[]; hasStart: boolean };
type StepNode = Node<StepNodeData, "step">;

export const stepPos = (s: Step, i: number) => s.layout ?? { x: 40, y: 30 + i * 130 };

function StepBox({ data, selected }: NodeProps<StepNode>) {
  const { step, index, partDone, waits } = data;
  return (
    <div className={`node step ${selected ? "sel" : ""}`} data-testid={`step-${step.id}`}>
      <Handle type="target" position={Position.Top} />
      <Handle type="target" position={Position.Right} id="prev-in" className="h-prev" isConnectable={false} />
      <div className="node-head">
        <span className="badge">{index + 1}</span>
        <b>{step.name ?? step.id}</b>
        {partDone && <span className="tag" title="A part counts as finished when this step is done">part out</span>}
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
    </div>
  );
}

const nodeTypes = { step: StepBox };

export function StepChart(props: { onSelectionIds: (ids: string[]) => void }) {
  const { project, update, select, selection, notify } = useStore();
  const partDone = project.simulation.partDoneStep ?? project.steps[project.steps.length - 1]!.id;

  const derived: StepNode[] = useMemo(
    () =>
      project.steps.map((s, i) => {
        const waits = leaves(s.startWhen)
          .filter((l) => !("step" in l.leaf) && !("afterStep" in l.leaf))
          .map((l) => describeCondition(l.leaf));
        return {
          id: s.id,
          type: "step" as const,
          position: stepPos(s, i),
          data: { step: s, index: i, partDone: s.id === partDone, waits, hasStart: !!s.startWhen },
          selected: selection.kind === "step" && selection.id === s.id,
        };
      }),
    [project.steps, partDone, selection],
  );
  const [nodes, setNodes] = useState<StepNode[]>(derived);
  // keep the diagram's own (multi-)selection; the store's selection only adds a highlight
  useEffect(() => setNodes((prev) => derived.map((n) => ({ ...n, selected: n.selected || !!prev.find((x) => x.id === n.id)?.selected })) as StepNode[]), [derived]);

  const edges: Edge[] = useMemo(() => {
    const out: Edge[] = [];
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
        if (prev) label = `${label ? label + ", " : ""}part ahead`;
        if (!l.direct) label = `${label ? label + " " : ""}(in OR/NOT)`;
        out.push({
          id: `cond:${s.id}:${l.path.join(".")}`,
          source: from,
          target: s.id,
          // lines to the part ahead go round the right-hand side, away from the normal flow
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
  }, [project.steps, selection]);

  const onNodesChange: OnNodesChange<StepNode> = (changes) => setNodes((ns) => changes.applyTo(ns));

  const onConnect = (c: Connection) => {
    if (!c.source || !c.target) return;
    const si = project.steps.findIndex((s) => s.id === c.source);
    const ti = project.steps.findIndex((s) => s.id === c.target);
    if (si < 0 || ti < 0) return;
    // a line to a step listed above means "wait for the part ahead": the same part would wait forever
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
    notify(
      previous
        ? `${c.target} now waits for ${c.source} to be done for the part ahead (a line to a step above means the part ahead). Click the line to change it.`
        : `${c.target} now waits for ${c.source} to be done. Click the line to change it.`,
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
      onNodeClick={(_e, n) => select({ kind: "step", id: n.id })}
      onEdgeClick={(_e, e) => {
        if (e.id.startsWith("default:")) select({ kind: "stepEdge", step: e.target, path: "default" });
        else select({ kind: "stepEdge", step: e.target, path: (e.data as { path: (number | "n")[] }).path });
      }}
      onPaneClick={() => select({ kind: "project" })}
      onSelectionChange={({ nodes: ns }) => props.onSelectionIds(ns.map((n) => n.id))}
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
