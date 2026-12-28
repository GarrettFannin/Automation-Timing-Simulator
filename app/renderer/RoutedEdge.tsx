import { BaseEdge, BezierEdge, type Edge, type EdgeProps, type Node } from "@xyflow/react";
import type { Box, Pt } from "../../src/edit/layout.js";
import { labelPoint, roundedPath, routeAll, type RouteLine } from "../../src/edit/route.js";

/** A line drawn square through the gaps between boxes (points worked out from the boxes, see src/edit/route.ts). */
export function RoutedEdge(props: EdgeProps) {
  const pts = (props.data as { points?: Pt[] } | undefined)?.points;
  if (!pts || pts.length < 2) return <BezierEdge {...props} />;
  const at = labelPoint(pts);
  return (
    <BaseEdge
      id={props.id}
      path={roundedPath(pts)}
      markerEnd={props.markerEnd}
      style={props.style}
      interactionWidth={14}
      label={props.label}
      labelX={at.x}
      labelY={at.y}
      labelStyle={props.labelStyle}
      labelShowBg={props.labelShowBg ?? true}
      labelBgStyle={props.labelBgStyle}
      labelBgPadding={props.labelBgPadding ?? [3, 1]}
      labelBgBorderRadius={props.labelBgBorderRadius ?? 3}
    />
  );
}
export const routedEdgeTypes = { routed: RoutedEdge };

/** The boxes as drawn now (measured sizes; also while dragging). */
export function boxesOf(nodes: Node[]): Map<string, Box> {
  const boxes = new Map<string, Box>();
  for (const n of nodes) {
    const w = n.measured?.width;
    const h = n.measured?.height;
    if (w && h) boxes.set(n.id, { x: n.position.x, y: n.position.y, w, h });
  }
  return boxes;
}

/**
 * The lines drawn the routed way. `kindOf` says how each line runs (undefined: leave it as it is). Lines with the
 * same two ends share a route key, made unique by their order.
 */
export function routeEdges<E extends Edge>(edges: E[], nodes: Node[], kindOf: (e: E) => RouteLine["kind"] | undefined): E[] {
  const boxes = boxesOf(nodes);
  const seen = new Map<string, number>();
  const keyOf = new Map<E, string>();
  const lines: RouteLine[] = [];
  for (const e of edges) {
    const kind = kindOf(e);
    if (!kind) continue;
    const base = `${e.source}>${e.target}`;
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    const key = n ? `${base}#${n}` : base;
    keyOf.set(e, key);
    lines.push({ key, from: e.source, to: e.target, kind });
  }
  const routes = routeAll(lines, boxes);
  return edges.map((e) => {
    const pts = keyOf.has(e) ? routes.get(keyOf.get(e)!) : undefined;
    return pts ? ({ ...e, type: "routed", data: { ...(e.data ?? {}), points: pts } } as E) : e;
  });
}
