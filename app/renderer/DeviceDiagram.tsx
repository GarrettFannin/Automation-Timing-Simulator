import { useEffect, useMemo, useState, useRef } from "react";
import { zoomTo } from "./zoomTo.js";
import {
  useReactFlow,
  useReactFlowStoreApi,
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
import { describeCondition, type Condition } from "../../src/schema/condition.js";
import type { BlockInstance } from "../../src/schema/project.js";
import type { BlockDefinition } from "../../src/schema/block.js";
import { andWith, leaves } from "./conditionOps.js";
import { interlockShort } from "./interlockText.js";
import { rangeText } from "./fields.js";
import { MACHINE, devicesView, useStore } from "./store.js";
import { deviceOwners, deviceUsers } from "../../src/engine/cycle.js";
import { arrangeDiagram } from "../../src/edit/arrange.js";
import { routeEdges, routedEdgeTypes } from "./RoutedEdge.js";

type BlockData = { block: BlockInstance; def?: BlockDefinition; foreign?: string; match?: boolean };
type SignalData = { name: string; text: string };
type RuleData = { name: string; text: string };
type DNode = Node<BlockData, "block"> | Node<SignalData, "signal"> | Node<RuleData, "rule">;

export const blockPos = (b: BlockInstance, i: number) => b.layout ?? { x: 40 + (i % 2) * 320, y: 40 + Math.floor(i / 2) * 230 };

function BlockBox({ data, selected }: NodeProps<Node<BlockData, "block">>) {
  const { block, def, foreign } = data;
  const firstParams = (def?.params ?? []).filter((p) => p.kind !== "bool").slice(0, 3);
  return (
    <div
      className={`node block cat-${def?.category ?? "Other"} ${selected ? "sel" : ""} ${foreign ? "foreign" : ""} ${data.match ? "match-mark" : ""}`}
      data-testid={`block-${block.id}`}
    >
      {foreign && <div className="foreign-banner">belongs to {foreign} (read only here)</div>}
      <Handle type="target" position={Position.Left} />
      <div className="node-head">
        <b>{block.id}</b>
        <span className="tag">{def?.name ?? block.type}</span>
      </div>
      {block.label && <div className="node-id">{block.label}</div>}
      <div className="node-body">
        <div className="muted">
          starts {block.initialState ?? def?.initialState}
          {block.startPosition !== undefined ? ` at ${block.startPosition}` : ""}
        </div>
        {firstParams.map((p) => (
          <div key={p.id} className="param">
            {p.id}: {rangeText(block.params[p.id], "")}
          </div>
        ))}
        {block.interlocks.map((il, i) => (
          <div key={i} className={`ilk ${il.onBlocked === "fault" ? "fault" : ""}`}>
            🔒 {interlockShort(il)}
          </div>
        ))}
      </div>
      <Handle type="source" position={Position.Right} />
    </div>
  );
}

function SignalBox({ data, selected }: NodeProps<Node<SignalData, "signal">>) {
  return (
    <div className={`node signal ${selected ? "sel" : ""}`} data-testid={`signal-${data.name}`}>
      <Handle type="target" position={Position.Left} />
      <div className="node-head">
        <span className="gate">≡</span>
        <b>{data.name}</b>
      </div>
      <div className="node-body small">{data.text}</div>
      <Handle type="source" position={Position.Right} />
    </div>
  );
}

function RuleBox({ data, selected }: NodeProps<Node<RuleData, "rule">>) {
  return (
    <div className={`node rule ${selected ? "sel" : ""}`} data-testid={`rule-${data.name}`}>
      <Handle type="target" position={Position.Left} />
      <div className="node-head">
        <span className="gate">⚠</span>
        <b>{data.name}</b>
      </div>
      <div className="node-body small">never: {data.text}</div>
    </div>
  );
}

const nodeTypes = { block: BlockBox, signal: SignalBox, rule: RuleBox };

/** Blocks and signals a condition depends on (sources of lines into whatever uses it). */
function sources(c: Condition): { id: string; kind: "block" | "signal"; text: string }[] {
  const out: { id: string; kind: "block" | "signal"; text: string }[] = [];
  for (const l of leaves(c)) {
    const x = l.leaf;
    if ("signal" in x) out.push({ id: `sig:${x.signal}`, kind: "signal", text: l.direct ? "" : "(in OR/NOT)" });
    else if ("distance" in x) {
      const t = describeCondition(x) + (l.direct ? "" : " (in OR/NOT)");
      out.push({ id: `blk:${x.block}`, kind: "block", text: t.replace(`${x.block} `, "") });
      out.push({ id: `blk:${x.distance.to}`, kind: "block", text: t });
    } else if ("block" in x)
      out.push({
        id: `blk:${x.block}`,
        kind: "block",
        text: describeCondition(x).replace(`${x.block} `, "") + (l.direct ? "" : " (in OR/NOT)"),
      });
    else if ("after" in x) out.push({ id: `blk:${x.after.split(".")[0]}`, kind: "block", text: describeCondition(x) });
  }
  return out;
}

export function DeviceDiagram(props: { onSelectionIds?: (ids: string[]) => void } = {}) {
  // tell the app where this pane is looking, for placing new devices
  const rf = useReactFlow();
  const rfStore = useReactFlowStoreApi();
  const { docId, scope: viewScope } = useStore();
  // coming back to the diagram: the same view as when it was left (zoom and position), not a fresh fit
  const [restore] = useState(() => {
    if (devicesView.docId !== docId) devicesView.byScope.clear();
    return devicesView.byScope.get(viewScope);
  });
  useEffect(() => {
    devicesView.docId = docId;
    devicesView.scope = viewScope;
    devicesView.live = () => rf.getViewport();
    return () => {
      const v = rf.getViewport();
      devicesView.last = v;
      devicesView.byScope.set(viewScope, v);
      devicesView.live = undefined;
    };
  }, [rf, docId, viewScope]);
  const { project, update, select, selection, notify, def, scope, setIlDraft } = useStore();
  // a subsystem shows its own devices, devices no subsystem owns, and the devices of others its interlocks read
  const shown = useMemo(() => {
    if (!scope || scope === MACHINE) return undefined;
    const owners = deviceOwners(project);
    const users = deviceUsers(project);
    // a shared device is drawn in every subsystem that commands it
    const own = new Set(
      project.blocks.filter((b) => (owners.get(b.id) ?? scope) === scope || (b.shared && users.get(b.id)?.has(scope))).map((b) => b.id),
    );
    const foreign = new Map<string, string>();
    for (const b of project.blocks) {
      if (!own.has(b.id)) continue;
      for (const il of b.interlocks) {
        for (const src of sources(il.requires)) {
          const id = src.id.slice(4);
          if (src.id.startsWith("blk:") && !own.has(id))
            foreign.set(id, project.subsystems.find((x) => x.id === owners.get(id))?.name ?? owners.get(id) ?? "");
        }
      }
    }
    return { own, foreign };
  }, [project, scope]);
  const blocksShown = shown ? project.blocks.filter((b) => shown.own.has(b.id) || shown.foreign.has(b.id)) : project.blocks;
  const relevant = (c: Condition) => !shown || sources(c).some((src) => !src.id.startsWith("blk:") || shown.own.has(src.id.slice(4)));
  const signalNames = Object.keys(project.signals).filter((n) => relevant(project.signals[n]!));
  const rightX = Math.max(720, ...blocksShown.map((b) => blockPos(b, project.blocks.indexOf(b)).x + 380));

  // matches: the device under the step table's cursor, or the devices of the selected step (dashed outline)
  const [tableMatch, setTableMatch] = useState<{ kind: string; ids: string[] } | null>(null);
  useEffect(() => {
    const h = (e: Event) => setTableMatch((e as CustomEvent).detail);
    window.addEventListener("ats:match", h);
    return () => window.removeEventListener("ats:match", h);
  }, []);
  const matchDevices = useMemo(() => {
    let on = true;
    try {
      on = localStorage.getItem("ats.matches") !== "0";
    } catch {
      /* default on */
    }
    if (tableMatch?.kind === "device") return new Set(tableMatch.ids);
    if (!on || selection.kind !== "step") return new Set<string>();
    const st = project.steps.find((x) => x.id === selection.id);
    return new Set((st?.actions ?? []).map((c) => (typeof c === "string" ? c : c.do).split(".")[0]!));
  }, [tableMatch, selection, project.steps]);
  const derived: DNode[] = useMemo(() => {
    const ns: DNode[] = blocksShown.map((b) => ({
      id: `blk:${b.id}`,
      type: "block" as const,
      position: blockPos(b, project.blocks.indexOf(b)),
      data: {
        block: b,
        def: def(b.type),
        ...(shown?.foreign.has(b.id) ? { foreign: shown.foreign.get(b.id) } : {}),
        ...(matchDevices.has(b.id) && !(selection.kind === "block" && selection.id === b.id) ? { match: true } : {}),
      },
      selected: selection.kind === "block" && selection.id === b.id,
    }));
    signalNames.forEach((name, i) =>
      ns.push({
        id: `sig:${name}`,
        type: "signal" as const,
        position: project.diagram?.signals[name] ?? { x: rightX, y: 40 + i * 120 },
        data: { name, text: describeCondition(project.signals[name]!) },
        selected: selection.kind === "signal" && selection.id === name,
      }),
    );
    project.rules.forEach(
      (r, i) =>
        relevant(r.never) &&
        ns.push({
          id: `rule:${i}`,
          type: "rule" as const,
          position: project.diagram?.rules[r.name] ?? { x: rightX, y: 80 + signalNames.length * 120 + i * 140 },
          data: { name: r.name, text: describeCondition(r.never) },
          selected: selection.kind === "rule" && selection.index === i,
        }),
    );
    return ns;
  }, [project, selection, def, shown, matchDevices]);
  const [nodes, setNodes] = useState<DNode[]>(derived);
  // Escape clears the diagram's own (multi-)selection as well
  // keep the diagram's own (multi-)selection; the store's selection only adds a highlight
  useEffect(
    () =>
      setNodes((prev) => derived.map((n) => ({ ...n, selected: n.selected || !!prev.find((x) => x.id === n.id)?.selected })) as DNode[]),
    [derived],
  );
  // Escape, placing and pasting: exactly these boxes are selected, nothing else
  const { only } = useStore();
  const mountedAt = useRef(only.n);
  useEffect(() => {
    // on opening the diagram, only a selection made just before (placing from another tab) applies
    if (!only.n || (only.n === mountedAt.current && Date.now() - only.at > 1500)) return;
    setNodes((ns) => ns.map((n) => ({ ...n, selected: only.ids.includes(n.id) })) as typeof ns);
    // picked in the table: zoom to and center the picked boxes
    if (only.fit && only.ids.length) zoomTo(rf, rfStore, only.ids);
  }, [only]);

  const baseEdges: Edge[] = useMemo(() => {
    const out: Edge[] = [];
    const known = new Set(derived.map((n) => n.id));
    project.blocks.forEach((b) =>
      b.interlocks.forEach((il, k) =>
        sources(il.requires).forEach((src, j) => {
          if (!known.has(src.id)) return;
          out.push({
            id: `il:${b.id}:${k}:${j}`,
            source: src.id,
            target: `blk:${b.id}`,
            label: `${il.action} needs ${src.kind === "signal" ? src.id.slice(4) : src.text}`.trim(),
            className: il.onBlocked === "fault" ? "edge-fault" : "edge-interlock",
            markerEnd: { type: MarkerType.ArrowClosed },
            data: { block: b.id, interlock: k },
          });
        }),
      ),
    );
    signalNames.forEach((name) =>
      sources(project.signals[name]!).forEach((src, j) => {
        if (!known.has(src.id)) return;
        out.push({
          id: `sg:${name}:${j}`,
          source: src.id,
          target: `sig:${name}`,
          label: src.text || undefined,
          className: "edge-signal",
          markerEnd: { type: MarkerType.ArrowClosed },
        });
      }),
    );
    project.rules.forEach((r, i) =>
      sources(r.never).forEach((src, j) => {
        if (!known.has(src.id)) return;
        out.push({ id: `rl:${i}:${j}`, source: src.id, target: `rule:${i}`, label: src.text || undefined, className: "edge-rule" });
      }),
    );
    return out;
  }, [project, derived]);
  // lines drawn square in the gaps between boxes, out of the right side and into the left (also while dragging)
  const edges: Edge[] = useMemo(() => routeEdges(baseEdges, nodes, () => "across"), [baseEdges, nodes]);

  const onNodesChange: OnNodesChange<DNode> = (changes) => setNodes((ns) => changes.applyTo(ns));

  // "Arrange" (scope bar): lay the boxes out with their real sizes and the lines as drawn
  const arrangeRef = useRef<() => void>(() => {});
  arrangeRef.current = () => {
    const list = rf.getNodes().map((n) => ({ id: n.id, w: n.measured?.width ?? 260, h: n.measured?.height ?? 160 }));
    const r = arrangeDiagram(
      list,
      edges.map((e) => ({ from: e.source, to: e.target })),
    );
    update((p) => {
      for (const [id, xy] of r.pos) {
        if (id.startsWith("blk:")) {
          const b = p.blocks.find((x) => x.id === id.slice(4));
          if (b) b.layout = xy;
        } else if (id.startsWith("sig:")) {
          p.diagram ??= { signals: {}, rules: {} };
          p.diagram.signals[id.slice(4)] = xy;
        } else if (id.startsWith("rule:")) {
          const rule = p.rules[Number(id.slice(5))];
          if (rule) {
            p.diagram ??= { signals: {}, rules: {} };
            p.diagram.rules[rule.name] = xy;
          }
        }
      }
    });
    setTimeout(() => void rf.fitView({ padding: 0.1, duration: 200 }), 60);
    notify(
      `Arranged ${r.pos.size} boxes.${r.linesThroughBoxes ? ` ${r.linesThroughBoxes} line${r.linesThroughBoxes === 1 ? " still runs" : "s still run"} behind a box.` : " No line runs behind a box."}`,
    );
  };
  useEffect(() => {
    const go = () => arrangeRef.current();
    window.addEventListener("ats:arrange-devices", go);
    return () => window.removeEventListener("ats:arrange-devices", go);
  }, []);

  const leafFor = (sourceId: string): Condition | undefined => {
    if (sourceId.startsWith("sig:")) return { signal: sourceId.slice(4) };
    if (sourceId.startsWith("blk:")) {
      const b = project.blocks.find((x) => x.id === sourceId.slice(4));
      const d = b && def(b.type);
      return b ? { block: b.id, is: b.initialState ?? d?.initialState ?? "state" } : undefined;
    }
    return undefined;
  };

  const onConnect = (c: Connection) => {
    if (!c.source || !c.target || c.source === c.target) return;
    const leaf = leafFor(c.source);
    if (!leaf) return;
    const what = describeCondition(leaf);
    if (c.target.startsWith("blk:") && c.source.startsWith("blk:")) {
      // a line from a device: a new interlock in the side panel, with that device; the action and state are chosen there
      const id = c.target.slice(4);
      setIlDraft({ block: id, action: "", device: c.source.slice(4), state: "", onBlocked: "wait" });
      select({ kind: "block", id });
      notify(`New interlock on ${id}: choose the action it holds and the state of ${c.source.slice(4)} in the side panel (yellow).`);
    } else if (c.target.startsWith("blk:")) {
      const id = c.target.slice(4);
      const b = project.blocks.find((x) => x.id === id)!;
      const d = def(b.type);
      const action = d?.actions[0]?.id ?? "run";
      update((p) => {
        p.blocks.find((x) => x.id === id)!.interlocks.push({ action, requires: leaf, onBlocked: "wait" });
      });
      select({ kind: "block", id, interlock: b.interlocks.length });
      notify(`Added an interlock: ${id}.${action} waits until ${what}. Pick the action and state in the panel on the right.`);
    } else if (c.target.startsWith("sig:")) {
      const name = c.target.slice(4);
      update((p) => {
        p.signals[name] = andWith(p.signals[name], leaf);
      });
      select({ kind: "signal", id: name });
      notify(`Signal ${name} now also needs ${what}. Change AND / OR in the panel on the right.`);
    } else if (c.target.startsWith("rule:")) {
      const i = Number(c.target.slice(5));
      update((p) => {
        p.rules[i]!.never = andWith(p.rules[i]!.never, leaf);
      });
      select({ kind: "rule", index: i });
    }
  };

  return (
    <ReactFlow
      nodes={nodes}
      edges={edges}
      nodeTypes={nodeTypes}
      edgeTypes={routedEdgeTypes}
      onNodesChange={onNodesChange}
      onConnect={onConnect}
      onNodeDragStop={(_e, _n, dragged) =>
        update((p) => {
          for (const n of dragged) {
            const pos = { x: Math.round(n.position.x), y: Math.round(n.position.y) };
            if (n.id.startsWith("blk:")) {
              const b = p.blocks.find((x) => x.id === n.id.slice(4));
              if (b) b.layout = pos;
            } else {
              p.diagram ??= { signals: {}, rules: {} };
              if (n.id.startsWith("sig:")) p.diagram.signals[n.id.slice(4)] = pos;
              else p.diagram.rules[p.rules[Number(n.id.slice(5))]!.name] = pos;
            }
          }
        })
      }
      onNodeClick={(_e, n) => {
        if (n.id.startsWith("blk:")) select({ kind: "block", id: n.id.slice(4) });
        else if (n.id.startsWith("sig:")) select({ kind: "signal", id: n.id.slice(4) });
        else select({ kind: "rule", index: Number(n.id.slice(5)) });
      }}
      onEdgeClick={(_e, e) => {
        if (e.id.startsWith("il:")) {
          const d = e.data as { block: string; interlock: number };
          select({ kind: "block", id: d.block, interlock: d.interlock });
        } else if (e.id.startsWith("sg:")) select({ kind: "signal", id: e.target.slice(4) });
        else select({ kind: "rule", index: Number(e.target.slice(5)) });
      }}
      onPaneClick={() => select({ kind: "project" })}
      onSelectionChange={({ nodes: ns }) => {
        const ids = ns.filter((n) => n.id.startsWith("blk:")).map((n) => n.id.slice(4));
        props.onSelectionIds?.(ids);
        window.dispatchEvent(new CustomEvent("ats:chart-picks", { detail: { kind: "device", ids } }));
      }}
      multiSelectionKeyCode={["Shift", "Control"]}
      deleteKeyCode={null}
      fitView={!restore}
      {...(restore ? { defaultViewport: restore } : {})}
      fitViewOptions={{ padding: 0.15, maxZoom: 1 }}
      minZoom={0.2}
    >
      <Background gap={20} />
      <Controls showInteractive={false} />
    </ReactFlow>
  );
}
