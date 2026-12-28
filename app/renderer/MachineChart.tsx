import { useEffect, useMemo, useState, useRef } from "react";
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
} from "@xyflow/react";
import { forEachLeaf, type Condition } from "../../src/schema/condition.js";
import { handoff, type ProjectFile } from "../../src/schema/project.js";
import { cycleInfo, deviceOwners, deviceUsers } from "../../src/engine/cycle.js";
import { useStore } from "./store.js";
import { routeEdges, routedEdgeTypes } from "./RoutedEdge.js";

type SubData = {
  id: string;
  name: string;
  steps: number;
  devices: string[];
  oneAtATime: boolean;
  loads: boolean;
  completes: boolean;
  onOpen: () => void;
};
type BufData = { id: string; name: string; capacity: number; initial: number };
type MNode = Node<SubData, "sub"> | Node<BufData, "buf">;

function SubBox({ data, selected }: NodeProps<Node<SubData, "sub">>) {
  return (
    <div className={`node subsys ${selected ? "sel" : ""}`} data-testid={`subsystem-${data.id}`} onDoubleClick={data.onOpen}>
      <Handle type="target" position={Position.Left} isConnectable={false} />
      <div className="node-head">
        <b>{data.name}</b>
      </div>
      <div className="node-id">{data.id}</div>
      <div className="node-body">
        <div>
          {data.steps} step{data.steps === 1 ? "" : "s"} · {data.oneAtATime ? "one cycle at a time" : "cycles may overlap"}
        </div>
        <div className="muted small">{data.devices.length ? data.devices.join(", ") : "no devices"}</div>
        {data.loads && <div className="sub-flag load">⬇ parts loaded here</div>}
        {data.completes && <div className="sub-flag done">✔ parts complete here</div>}
        <button className="link" onClick={data.onOpen} data-testid={`open-${data.id}`}>
          Open its steps ▸
        </button>
      </div>
      <Handle type="source" position={Position.Right} isConnectable={false} />
      <Handle type="source" position={Position.Bottom} id="reads-out" className="h-prev" isConnectable={false} />
      <Handle type="target" position={Position.Top} id="reads-in" className="h-prev" isConnectable={false} />
    </div>
  );
}

function BufBox({ data, selected }: NodeProps<Node<BufData, "buf">>) {
  const slots = Math.min(data.capacity, 8);
  return (
    <div className={`node buffer ${selected ? "sel" : ""}`} data-testid={`buffer-${data.id}`}>
      <Handle type="target" position={Position.Left} isConnectable={false} />
      <div className="node-head">
        <b>{data.name}</b>
      </div>
      <div className="slots">
        {Array.from({ length: slots }, (_, i) => (
          <span key={i} className={i < data.initial ? "slot full" : "slot"} />
        ))}
        {data.capacity > slots && <span className="muted small"> … {data.capacity}</span>}
      </div>
      <div className="muted small">
        holds {data.capacity}
        {data.initial ? `, starts with ${data.initial}` : ""}
      </div>
      <Handle type="source" position={Position.Right} isConnectable={false} />
    </div>
  );
}

const nodeTypes = { sub: SubBox, buf: BufBox };

/** Subsystem pairs where one reads the other: a step or device of the other in its conditions. */
function handshakes(project: ProjectFile): { from: string; to: string; what: string }[] {
  const owners = deviceOwners(project);
  const subOfStep = new Map(project.steps.map((s) => [s.id, s.subsystem ?? ""]));
  const out = new Map<string, { from: string; to: string; what: Set<string> }>();
  const note = (reader: string, c: Condition | undefined, seen = new Set<string>()) => {
    if (!c) return;
    forEachLeaf(c, (leaf) => {
      let other: string | undefined;
      let what = "";
      if ("signal" in leaf) {
        if (!seen.has(leaf.signal)) {
          seen.add(leaf.signal);
          note(reader, project.signals[leaf.signal], seen);
        }
        return;
      }
      if ("distance" in leaf) {
        // the axis that is not the reader's own
        const pick = owners.get(leaf.block) !== reader ? leaf.block : leaf.distance.to;
        other = owners.get(pick);
        what = pick;
      } else if ("block" in leaf) {
        other = owners.get(leaf.block);
        what = leaf.block;
      } else if ("step" in leaf || "afterStep" in leaf) {
        const id = "step" in leaf ? leaf.step : leaf.afterStep;
        other = subOfStep.get(id);
        what = id;
      } else if ("after" in leaf) {
        what = leaf.after.split(".")[0]!;
        other = owners.get(what);
      }
      if (!other || other === reader) return;
      const key = `${other}>${reader}`;
      const e = out.get(key) ?? { from: other, to: reader, what: new Set<string>() };
      e.what.add(what);
      out.set(key, e);
    });
  };
  for (const s of project.steps) {
    if (!s.subsystem) continue;
    note(s.subsystem, s.startWhen);
    note(s.subsystem, s.completesWhen);
    for (const a of s.actions) if (typeof a !== "string") note(s.subsystem, a.startWhen);
  }
  return [...out.values()].map((e) => ({ from: e.from, to: e.to, what: [...e.what].join(", ") }));
}

export const subPos = (i: number, layout?: { x: number; y: number }) => layout ?? { x: 40 + i * 560, y: 60 };
export const bufPos = (i: number, layout?: { x: number; y: number }) => layout ?? { x: 360 + i * 560, y: 250 };

/** The machine overview: subsystems, the buffers between them, and who reads whom. */
export function MachineChart() {
  const { project, update, select, selection, setScope } = useStore();
  const info = useMemo(() => cycleInfo(project), [project]);
  const owners = useMemo(() => deviceOwners(project), [project]);
  const users = useMemo(() => deviceUsers(project), [project]);

  const derived: MNode[] = useMemo(() => {
    const ns: MNode[] = project.subsystems.map((sub, i) => {
      const steps = project.steps.filter((s) => s.subsystem === sub.id);
      const seq = info.sequences.find((q) => q.id === sub.id);
      return {
        id: `sub:${sub.id}`,
        type: "sub" as const,
        position: subPos(i, sub.layout),
        data: {
          id: sub.id,
          name: sub.name ?? sub.id,
          steps: steps.length,
          devices: [...owners]
            .filter(([b, o]) => o === sub.id || (project.blocks.find((x) => x.id === b)?.shared && users.get(b)?.has(sub.id)))
            .map(([b]) => b),
          oneAtATime: seq?.nextCycleStarts === "afterCycle",
          loads: steps.some((s) => s.partLoaded !== undefined),
          completes: steps.some((s) => s.partComplete !== undefined),
          onOpen: () => setScope(sub.id),
        },
        selected: selection.kind === "subsystem" && selection.id === sub.id,
      };
    });
    project.buffers.forEach((bf, i) =>
      ns.push({
        id: `buf:${bf.id}`,
        type: "buf" as const,
        position: bufPos(i, bf.layout),
        data: { id: bf.id, name: bf.name ?? bf.id, capacity: bf.capacity, initial: bf.initial },
        selected: selection.kind === "buffer" && selection.id === bf.id,
      }),
    );
    return ns;
  }, [project, info, owners, users, selection, setScope]);
  const [nodes, setNodes] = useState<MNode[]>(derived);
  // Escape clears the diagram's own (multi-)selection as well
  useEffect(() => setNodes(derived), [derived]);
  // Escape, placing and pasting: exactly these boxes are selected, nothing else
  const { only } = useStore();
  const mountedAt = useRef(only.n);
  useEffect(() => {
    // on opening the diagram, only a selection made just before (placing from another tab) applies
    if (!only.n || (only.n === mountedAt.current && Date.now() - only.at > 1500)) return;
    setNodes((ns) => ns.map((n) => ({ ...n, selected: only.ids.includes(n.id) })) as typeof ns);
  }, [only]);
  const onNodesChange: OnNodesChange<MNode> = (changes) => setNodes((ns) => changes.applyTo(ns));

  const edges: Edge[] = useMemo(() => {
    const out: Edge[] = [];
    const seen = new Set<string>();
    for (const s of project.steps) {
      if (!s.subsystem) continue;
      if (s.putsInto) {
        const b = handoff(s.putsInto).buffer;
        const id = `put:${s.subsystem}:${b}`;
        if (!seen.has(id))
          out.push({
            id,
            source: `sub:${s.subsystem}`,
            target: `buf:${b}`,
            label: "puts parts",
            className: "edge-part",
            markerEnd: { type: MarkerType.ArrowClosed },
          });
        seen.add(id);
      }
      if (s.takesFrom) {
        const b = handoff(s.takesFrom).buffer;
        const id = `take:${b}:${s.subsystem}`;
        if (!seen.has(id))
          out.push({
            id,
            source: `buf:${b}`,
            target: `sub:${s.subsystem}`,
            label: "takes parts",
            className: "edge-part",
            markerEnd: { type: MarkerType.ArrowClosed },
          });
        seen.add(id);
      }
    }
    for (const h of handshakes(project)) {
      out.push({
        id: `reads:${h.from}:${h.to}`,
        source: `sub:${h.from}`,
        sourceHandle: "reads-out",
        target: `sub:${h.to}`,
        targetHandle: "reads-in",
        label: `reads ${h.what}`,
        className: "edge-handshake",
        markerEnd: { type: MarkerType.ArrowClosed },
      });
    }
    return out;
  }, [project]);
  // lines drawn square in the gaps: parts left to right, handshakes ("reads") bottom to top
  const routed = useMemo(() => routeEdges(edges, nodes, (e) => (e.sourceHandle === "reads-out" ? "down" : "across")), [edges, nodes]);

  return (
    <ReactFlow
      nodes={nodes}
      edges={routed}
      nodeTypes={nodeTypes}
      edgeTypes={routedEdgeTypes}
      onNodesChange={onNodesChange}
      onNodeDragStop={(_e, _n, dragged) =>
        update((p) => {
          for (const n of dragged) {
            const [kind, id] = n.id.split(":") as [string, string];
            const pos = { x: Math.round(n.position.x), y: Math.round(n.position.y) };
            if (kind === "sub") {
              const sub = p.subsystems.find((x) => x.id === id);
              if (sub) sub.layout = pos;
            } else {
              const bf = p.buffers.find((x) => x.id === id);
              if (bf) bf.layout = pos;
            }
          }
        })
      }
      onNodeClick={(_e, n) => {
        const [kind, id] = n.id.split(":") as [string, string];
        select(kind === "sub" ? { kind: "subsystem", id } : { kind: "buffer", id });
      }}
      onPaneClick={() => select({ kind: "project" })}
      deleteKeyCode={null}
      fitView
      fitViewOptions={{ padding: 0.25, maxZoom: 1 }}
      minZoom={0.2}
    >
      <Background gap={20} />
      <Controls showInteractive={false} />
    </ReactFlow>
  );
}
